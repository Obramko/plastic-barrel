# Firmware fixes are ticked, never detected

## What we tried

One printer model's firmware leaves a "prepared" flag set after its own start macro, which gets in the
way of the next start. A fix reset the flag on any printer whose config had a macro variable of that name, and a
later attempt put a check for that one model into the shared start code.

## What went wrong

Another vendor can use the same macro or variable name for something else. A farm that writes to a
printer because it spotted a familiar name acts blind, and a write to a printer is a safety matter. The
one-model check in shared code was rejected for the same reason.

## What we do now

Behaviour that exists because of one model's firmware is a quirk (`core/src/printer-config/quirks.ts`):
a checkbox on the model, profile or printer, listed by vendor and model, written into
`plastic-barrel.cfg`. Checks against the printer's live config are an extra guard on top of the
checkbox, never a replacement for it.
