# Exclude an object on a picture of the bed (P27, 12.4bo): plan

> **For agentic workers:** follow superpowers:test-driven-development task by task. Each task ends with
> its tests green and a commit.

**Goal:** while a printer prints, a person opens a picture of its bed from the printer page, sees every
object of the print where it lies, with the one printing now and the ones already skipped marked, and
excludes one, as Mainsail does. The picture is a component of its own, so "Link the file" can reuse it
(P28, 12.4bj).

**Today:** Klipper's `exclude_object` is read only. The adapter subscribes to `excluded_objects`, the run
tracker stores the names on the run and counts their parts as rejects when the run settles (M2c spec 4.4).
Nothing in the manager sends `EXCLUDE_OBJECT`.

**Shape:**

- The objects come from Klipper on request (`printer.objects.query` of `exclude_object`: `objects` with
  `name`, `center`, `polygon`; `excluded_objects`; `current_object`), not through the event stream: they
  matter only while the picture is open, and a print of 40 objects with outlines is several kilobytes.
- The bed is the printer's axis limits (`snapshot.axisLimits`), which the bed screws dialog already
  draws with.
- Excluding is a control action, `exclude_object`, like pause and cancel: it takes a printing or paused
  job, leaves the printer's mode as it is, goes through the write guard, and lands in the printer log as
  "Object excluded by Bob" with the object's name. It needs `prints.cancel`: it cancels part of the print.
- The line is `EXCLUDE_OBJECT NAME="<name>"`. Klipper reads extended parameters with `shlex`, so the
  quotes keep a name with spaces whole; the guard takes only a name without quotes, backslashes,
  semicolons or line breaks.

## Decisions taken alone

1. **The last object is refused** (409 `last_object`): excluding every object leaves a print that moves
   and prints nothing. The dialog says to cancel the print instead.
2. **An object already skipped answers 204** and sends nothing, so two people pressing at once both see
   it done.
3. **An unknown name answers 409 `unknown_object`**; names compare without case, as Klipper upper-cases
   them.
4. **The entry point is the "Current print" panel** of the printer page: a button "Exclude an object…"
   for a printer that has `exclude_object` and a person with `prints.cancel`. The kiosk does not get it
   in this piece.
5. **The dialog polls every five seconds** while it is open, so the object printing now and what others
   excluded stay current.
6. **The list shows Klipper's names, not part names.** A person picks the object by where it lies on
   the bed; the names a file gives its objects are P28's subject.

## Tasks

1. **Core.** `exclude_object` in `CONTROL_ACTIONS`, taking `printing` and `paused`, a print action;
   `object_excluded` printer log event. Tests in `control.test.ts`.
2. **Write guard and adapter.** Step `{ kind: 'exclude_object', name }`, its line and guard check;
   `printObjects()` and `excludeObject(name)` in the Moonraker adapter. Tests in `write-guard.test.ts`
   and `adapter.test.ts` against the simulator.
3. **Simulator.** `exclude_object.objects` carry `center` and `polygon` from `EXCLUDE_OBJECT_DEFINE`, and
   `current_object` follows the print. Test in `sim.test.ts`.
4. **Control and routes.** `PrinterControl.printObjects` and `excludeObject` with the three refusals;
   `GET /api/printers/{id}/print-objects` (`printers.view`) and `POST /api/printers/{id}/exclude-object`
   (`prints.cancel`, kiosk allowed). Tests in `printer-control.test.ts` and the routes test;
   `pnpm api:generate`.
5. **Web.** `BedPicture` (SVG, the bed's front at the bottom, objects numbered, states: printing now,
   excluded, selected) in `features/bed/`; `ExcludeObjectDialog` loaded lazily from the panel, with the
   picture and a list beside it (the list is the keyboard path), and the confirm. The log text in
   `warningText.ts`. Tests with Testing Library.
6. **Docs.** `docs/user/en|uk/daily-work/printer-control.md`: a section "Exclude an object" and the
   permission table; a new shot `printer-exclude-object` of a printing simulator printer; stamp the
   Ukrainian page. `pnpm i18n:extract`.
