# 0011. Settings in the database, with per-person overrides; places for printers

Status: Accepted · Date: 2026-10-26 · Spec: 2.1.8, 3.1a, 3.2, 4.8.4a, 5.1.7, 9.4, 9.4a

## Context

The first prototype read the visit tolerance and the Telegram grouping window from environment
variables, kept the language in the browser, and placed printers on a single lettered rack. The owner
wants everything configurable from the UI, with a farm-wide value and a personal one: one operator is
happy to come every 20 minutes, another wants at most one visit an hour. The farm itself has several
tables, a rack and a spot on the floor, each with its own name.

## Decision

- Environment variables hold only infrastructure and first-start values (spec 9.4). Everything else
  lives in the database and is edited in the UI.
- Settings have two layers: farm defaults (permission `settings.manage`) and per-person overrides that
  each signed-in user edits for themselves. A missing override means the farm value. The first set:
  language, time zone, next-visit tolerance, next-visit minimum interval, the next-visit idle
  allowance (how many printers may stand idle before anyone is called), the Telegram grouping window
  (farm only).
- The API returns the effective value next to the farm default and the override, so clients never
  merge layers themselves. Anything computed for a person (the next visit, bot messages) uses that
  person's effective settings.
- The minimum interval and the idle allowance decide only when a person is called (the should-go
  time); when a person can go depends on the tolerance alone. The last visit is the last time anyone
  confirmed a check or cleared a plate on a printer in service.
- Printers stand in places: a named spot with a kind (rack, table, floor) and a grid. A printer has a
  place and a cell, or neither. The old single-rack grid moves into a place created by the migration.
- Group Telegram chats speak the farm language; private chats speak their user's language.

## Consequences

A farm can be set up entirely from the browser. Every value read from settings needs a default in
code, so a fresh database works without any setup. Per-person results (the visit) are computed per
client instead of once, which is cheap at farm scale.
