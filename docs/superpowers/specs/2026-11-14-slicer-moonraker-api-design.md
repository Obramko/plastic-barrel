# Moonraker uploads on slicer addresses

Status: draft, 2026-11-14. Changes M2b spec 2.6 and {4.6.2} of the farm manager design. Builds on
`2026-11-14-personal-slicer-addresses-design.md`.

## Why

A slicer address speaks the part of the OctoPrint API that slicers use for "Upload" and "Upload and print"
(M2b spec 2.6). Slicers now offer a second, separate way to reach a Klipper printer:

- OrcaSlicer 2.4.0 added the host type "Moonraker (Klipper)" next to "Octo/Klipper"
  (SoftFever/OrcaSlicer#13991). It talks to Moonraker's own API: `GET /server/info` to test the
  connection, `POST /server/files/upload` to send a file. The pull request keeps "Octo/Klipper" only for
  printers that run Moonraker's OctoPrint emulation.
- PrusaSlicer has a "Moonraker" host type with the same two calls.

A person whose printers run Klipper picks "Moonraker" in that list, pastes their slicer address, presses
"Test" and gets an error, because the address answers only the OctoPrint routes. Our own hint does not
help: it says "host type OctoPrint", and OrcaSlicer's list has no entry with that name, only
"Octo/Klipper".

The slicer address answers both APIs, so either host type works.

## What changes for people

The running example: printers Luna, Mittens and Tiger share the profile "Cat Tower 0.4"; Whiskers has a
slicer address for it.

1. Whiskers adds a physical printer in OrcaSlicer, picks host type "Moonraker (Klipper)" or
   "Octo/Klipper", pastes the same address and key, and "Test" succeeds with either.
2. "Upload" and "Upload and print" behave as they do today: the file becomes an upload sent by Whiskers
   through the "Cat Tower 0.4" address, and nothing starts on a printer (M2b decision 14).
3. The hint in the slicer address dialog says to add a physical printer with host type "Moonraker"
   or "Octo/Klipper". Nothing else on the screens changes.

## The routes

All four sit under the address, next to the OctoPrint ones: `/slicer/<segment>/server/info` and so on.
Each checks the key in `X-Api-Key` the same way the OctoPrint routes do (personal slicer addresses design,
"Server"): a wrong key, or an owner without `files.upload`, gets 403 `invalid_slicer_key` before a
request body is read.

| Route | Answer |
|---|---|
| `GET /server/info` | `{"result": {...}}` with `klippy_connected: true`, `klippy_state: "ready"`, `moonraker_version` and `api_version_string` of the Moonraker release whose upload API this follows, and empty `components`, `failed_components` and `warnings`. OrcaSlicer needs `result.klippy_state`; PrusaSlicer needs `result.moonraker_version` to be a string. |
| `GET /server/files/roots` | `{"result": [{"name": "gcodes", "path": "/gcodes", "permissions": "rw"}]}`. OrcaSlicer fills its storage picker from this; one root means the person has nothing to pick. |
| `POST /server/files/upload` | The same handling as `POST /api/files/local`: the file in `file`, `print=true` for "Upload and print". `root`, `path`, `checksum` and `plateindex` are read and ignored. The answer is 201 with the object at the top level, as Moonraker sends it: `{"item": {"path", "root": "gcodes", "modified", "size", "permissions": "rw"}, "print_started": false, "print_queued", "action": "create_file"}`. `item.path` is the name the file came with. |
| `POST /printer/print/start` | 200 `{"result": "ok"}` and nothing else. It never starts anything. |

`print_queued` is true when the upload asked to print and false otherwise. OrcaSlicer reads it after an
"Upload and print": when both `print_started` and `print_queued` are false, it sends
`POST /printer/print/start` itself. "Queued" is also what the farm does with such a file: it waits for a
person to start it from the notification. The no-op `printer/print/start` route covers any client that
sends the start call anyway.

Errors keep the codes and bodies of the OctoPrint upload route: 400, 403, 413, 415 and 507, with the
farm's own error body. The slicers show the body as they get it.

OrcaSlicer calls `GET /server/info` before every upload, so that route reads nothing beyond the key check
and does not change the address's `last_file_at`; only an upload does.

Nothing else of Moonraker's API is answered: no websocket, no printer objects, no file listing. Any other
path under the address stays 404, as today.

## Decisions

- **Both APIs on one address.** The person does not choose an API when making the address, and an
  address already in a slicer keeps working.
- **`print_queued` on "Upload and print".** It tells the slicer the farm took the job, which stops
  OrcaSlicer from asking to start the print. The alternative, `print_started: true`, would claim a print
  that did not begin.
- **One storage root.** The farm stores files in one place; showing a choice would mean nothing.
- **The version answered is a fixed Moonraker release**, as the OctoPrint routes answer a fixed
  OctoPrint version. The builder picks the current Moonraker release and notes it in the code.
- **`.gcode.3mf` stays refused.** OrcaSlicer's "Use 3MF instead of G-code" sends a `.gcode.3mf` and a
  `plateindex` through both host types. The upload still answers 415 for it, as M2b spec 2.1 says.

## Out of scope

- OrcaSlicer's "Device" tab for Moonraker printers (its `MoonrakerPrinterAgent`). It keeps a websocket to
  one live printer and reads its state; a farm address is not one printer.
- OrcaSlicer plugins (OrcaSlicer 2.5.0), listed in the backlog by the project 3MF design.

## Testing

- Route tests next to the OctoPrint ones in `packages/api/src/routes/slicer.test.ts`: `server/info` with a
  right and a wrong key; `server/files/roots`; an upload through `server/files/upload` stored like one
  through `api/files/local`; `print=true` answers `print_queued: true` and starts nothing;
  `printer/print/start` changes nothing; a `.gcode.3mf` gets 415; an unknown path under the address still
  gets 404.
- By hand against OrcaSlicer 2.5 with host type "Moonraker (Klipper)": "Test", "Upload", "Upload and
  print". The same with PrusaSlicer's "Moonraker" host type.

## Left to the builder

The exact wording of the hint and its Ukrainian translation; the Moonraker version answered; whether the
two APIs share one route module.
