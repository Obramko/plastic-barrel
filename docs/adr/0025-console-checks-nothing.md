# 0025. The console checks nothing it sends

Status: Accepted · Date: 2026-12-22 · Supersedes [0024](0024-console-sends-free-gcode.md) in part · Spec: printer console design

## Context

ADR 0024 gave administrators a console and a check of its own for it: only a fixed list of commands during a
print, no command that starts a print, one line at a time, and nothing while another action held the printer.
The owner decided that it should work as Fluidd's console does, and that the person who types a command
answers for it. Every refused command could be sent from Fluidd anyway, where the farm records nobody.

## Decision

- The farm sends what a person types at the console as it is, one line or several, at any time: during a
  print, a pause or a print start, and while another command runs. It asks for no confirmation. What Klipper
  or Moonraker refuses is shown as their answer.
- The text does not go through the write guard, and the command neither takes the printer's lock nor waits for
  it. To the rest of the farm it is a command sent from Fluidd.
- `M112` goes to the emergency stop at once.
- The rest of ADR 0024 stands: the permission `printers.console`, by default for administrators only, never a
  kiosk or a bot; the log entry with the person; and every other G-code line stays a typed step that the
  guard checks.

## Consequences

An administrator can ruin a print, or crash a head, with one line. The printer log says who sent it.

A print started with `SDCARD_PRINT_FILE` skips the farm's checks of the plate and the spool, and the farm
follows it as a print started from Fluidd.

A command and a button of the farm can reach Klipper together. Klipper runs them one after the other, in the
order they came.
