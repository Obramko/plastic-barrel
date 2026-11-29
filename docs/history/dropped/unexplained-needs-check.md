# Investigating two printers that needed a check at once

Logged on 9 November 2026 as F129; closed on 29 November 2026 when the scope of the first public release
was chosen.

## What it was

Two printers of the same model, Whiskers and Mittens, got "needs a check" in the same minute one
morning, and nobody had changed their addresses. The plan was to read each printer's `klippy.log` and
`moonraker.log` for a lost connection or a Klipper restart.

## Why it went

It happened once and did not come back in the weeks after. Since then the server asks a printer what
happened while it could not see it (F190b) and no longer latches an unchanged printer after a clean
restart (F190).

## What replaced it

Nothing. The rule it led to is the lesson [read the printer's own logs first](../lessons/printer-logs-first.md).
