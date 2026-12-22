# 0024. A console sends free G-code through a check of its own

Status: Accepted · Date: 2026-12-22 · The check of the lines superseded by [0025](0025-console-checks-nothing.md) · Spec: printer console design

## Context

Every G-code line the farm sends is a typed step: the write guard knows each line's form and checks its
parameters (rule H19 of the first milestone's plan, printer control design 1.5). A typo or an injected line
can therefore never reach a printer. The price is that work without a button happens in Fluidd or Mainsail,
where the farm neither sees nor records it.

## Decision

- People with the permission `printers.console` send free G-code from the printer page, one line at a time.
  By default only administrators have it. No kiosk and no bot sends such a line.
- These lines go through a separate check of the write guard. While a print runs or is paused, or while the
  job is unknown, it passes only a fixed list of commands that neither move nor heat, and only when the
  printer's config does not replace them with macros. It never starts a print.
- Every other G-code line stays a typed step. New features add steps; they do not use the console's check.

## Consequences

An administrator can now break a printer's settings or crash its head from the farm, as from Fluidd. The
farm records who did it, and the printer leaves auto first.

The list of commands safe during a print is kept by hand. A command missing from it is refused, so an
outdated list is a nuisance and not a danger.
