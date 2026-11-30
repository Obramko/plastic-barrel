# Moonraker uploads on slicer addresses: plan

**Goal:** a slicer set up with host type "Moonraker" (OrcaSlicer 2.4+, PrusaSlicer) can test the connection
and send files to a personal slicer address, as one set up with "Octo/Klipper" already can.

**Spec:** `docs/superpowers/specs/2026-11-14-slicer-moonraker-api-design.md`

**Architecture:** four routes join the two OctoPrint ones in `packages/api/src/routes/slicer.ts`, behind the
same key check. Both upload routes share one handler body: check the key, read the form with
`receiveGcode`, store the file through `UploadService.receive`, touch the address. Only the answer differs.
The upload stays one multipart request; the upload sessions in parts (#256) are a separate path that
slicers do not use.

**Tech stack:** Fastify + TypeBox, vitest with `app.inject`.

## Constraints

- A wrong key, or an owner without `files.upload`, gets 403 `invalid_slicer_key` before the body is read,
  on all four routes.
- `GET /server/info` and `GET /server/files/roots` read nothing but the key and never touch
  `last_file_at`; OrcaSlicer calls `server/info` before every upload.
- `POST /printer/print/start` never starts a print or changes any row.
- Tests send the requests the slicers send: OrcaSlicer `src/slic3r/Utils/Moonraker.cpp` at commit
  `3bfabc98` and PrusaSlicer `src/slic3r-shared/src/Slic3r/Biz/PrintHost/PrintHostMoonraker.cpp` at commit
  `e6c85c50`. Their form puts `root`, `plateindex`, `print` and `path` before the `file` part.
- The version answered is Moonraker v0.11.0, API 1.5.0 (the latest release on 2026-11-14).

## Task 1: Moonraker routes (test first)

**Files:** `packages/api/src/routes/slicer.test.ts`, `packages/api/src/routes/slicer.ts`

Tests, next to the OctoPrint ones:

1. `GET server/info` with the right key answers `result.klippy_state = "ready"` and a string
   `result.moonraker_version`; a wrong key and a missing key get 403; `last_file_at` stays as it was.
2. `GET server/files/roots` answers one writable root `gcodes`.
3. An upload in OrcaSlicer's shape (`root=gcodes`, `print=false`, then `file`) answers 201 with
   `item.path` = the file name, `root: "gcodes"`, `print_started: false`, `print_queued: false`,
   `action: "create_file"`, and is stored like an OctoPrint upload: source `slicer`, the address's owner
   and profile, `last_file_at` set.
4. `print=true` answers `print_queued: true`, marks the upload `printRequested` and starts nothing.
5. PrusaSlicer's shape (`root=gcodes`, `path=cat toys`, `print=true`, then `file`) is taken the same way.
6. `POST printer/print/start` with `{"filename": …}` answers `{"result": "ok"}` and changes no row;
   a wrong key gets 403.
7. A `.gcode.3mf` with `plateindex=1` answers 415 `three_mf`.
8. A wrong key on the upload gets 403 and stores nothing.
9. Other Moonraker paths under the address (`printer/objects/query`, `server/files/list`, `websocket`)
   stay 404.

Then the routes, and `pnpm api:generate` for the OpenAPI document.

## Task 2: Hint and guide

**Files:** `packages/web/src/features/files/SlicerEndpoint.tsx`, the message catalogs,
`docs/guide/slicer-upload.md`

- The dialog says to add a physical printer with host type "Moonraker" or "Octo/Klipper"; Ukrainian
  translation in the catalog; `pnpm i18n:extract`.
- The guide names both host types, what each "Test" calls, and that "Upload and print" behaves the same
  through both. The `.gcode.3mf` refusal is mentioned with the slicer option that causes it.

## Review focus

- The 403 must come before the form is read on the Moonraker upload, as on the OctoPrint one (test 8).
- `print_queued` must follow `print`; a wrong value makes OrcaSlicer send its own start call (test 3, 4).
- `server/info` must not touch the address (test 1).
