# The OrcaSlicer plugin: plan

**Goal:** an OrcaSlicer 2.5 printer agent that sends a plate's gcode to a personal slicer address compressed
and in parts (release 1), links slicer plates to farm plates so a re-slice becomes a version from the
slicer (release 2), and sends the project 3MF with it (release 3).

**Spec:** `docs/superpowers/specs/2026-11-15-orca-plugin-design.md`

**Architecture:** the server gains a `farm/` group of routes under each slicer address
(`packages/api/src/routes/slicer.ts` or a sibling module), checked by the same key as the OctoPrint and
Moonraker routes. Sessions reuse `UploadSessions` (`packages/api/src/upload-sessions.ts`) with the
address's owner as the session owner; a gzip session wraps the finish stream in `zlib.createGunzip` with a
byte limit. The plugin is one Python file in `packages/orca-plugin/`, standard library only, tested with
`unittest` against a fake `orca` module.

**Tech stack:** Fastify + TypeBox, vitest with `app.inject`; Python 3.12 `unittest`; React for the address
dialog and the release 2 screens.

## Constraints

- Every `farm/` route answers 403 `invalid_slicer_key` before reading a body, as the other slicer routes.
- A session opened through an address is invisible to other addresses and to the cookie session API (404).
- The limits apply to the plain size: `plainSizeBytes` against `gcodeMaxMiB` and the room check, and the
  gunzip stream stops past `plainSizeBytes`.
- The plugin has no dependencies outside Python's standard library and stays one file.
- Each release is its own pull request (or several), built when the owner asks. Release 2 needs release 1
  merged; release 3 needs release 1 and works without release 2.
- Tests run only for the touched packages while working (`pnpm exec vitest run <files>`,
  `pnpm --filter @plastic-barrel/orca-plugin test`); the coordinator runs the full `pnpm check` before
  merging.

## Release 1: sending

### Task 1: `farm/info` and slicer sessions (test first)

**Files:** `packages/api/src/routes/slicer.ts` (or `slicer-farm.ts`), its test, `packages/api/src/upload-sessions.ts`

Tests:

1. `GET farm/info` with the right key answers the plugin version, the owner's effective language, the
   profile, `canConfirm`, `partSizeBytes` and `maxPlainBytes`; a wrong key gets 403; `last_file_at` stays.
2. A gzip session of a cat-toy gcode, sent in two parts and finished, ends `done` with `kind: "waiting"`
   and an upload stored like one through `api/files/local` (source `slicer`, the owner, the profile,
   `last_file_at` set). The stored file's `sha256` is that of the plain bytes.
3. An `identity` session does the same.
4. `plainSizeBytes` over `gcodeMaxMiB` gets 413 `file_too_large` at the opening; a gzip body that inflates
   past `plainSizeBytes` fails with 413 `past_declared_size` and stores nothing.
5. A zipped 3MF inside a gzip session fails at the finish with 415 `three_mf`.
6. The session's id under another address, or under `/api/upload-sessions`, gets 404.
7. `print=true` marks the upload `printRequested` and starts nothing.
8. An address whose owner lost `files.upload` gets 403 on a part and on the finish.

Then the routes. `UploadSessions` may need an option for a finish that transforms the stream and for a
head check run at the finish; keep the session code free of gcode knowledge (upload sessions design,
section 7). `pnpm api:generate`.

### Task 2: the plugin package

**Files:** `packages/orca-plugin/package.json`, `packages/orca-plugin/plastic_barrel_orca.py`,
`packages/orca-plugin/tests/`, root `package.json` (`check` runs the plugin's tests)

- The PEP 723 header: name, version `1.0.0`, type `printer-connection`, the OrcaSlicer version it was
  checked with. A test reads the header the way the server will (Task 5).
- A fake `orca` module in the tests with `printer_agent.PrinterAgentBase`, the data types the agent uses,
  `host.ui.push_notification` and `register_capability`, enough to import the plugin outside OrcaSlicer.
- `python3 -I -m unittest discover` from the package script; a missing `python3` fails with a message that
  names Python 3.12.
- `CONTRIBUTING.md` lists Python 3.12 under the requirements.

### Task 3: the agent's send (test first)

**Files:** `packages/orca-plugin/plastic_barrel_orca.py`, `packages/orca-plugin/tests/`

Tests against a small `http.server` in the test that speaks the `farm/` routes:

1. The plate's gcode is taken from a `.gcode.3mf` built in the test (two plates; the right one is sent).
2. The gcode is gzipped, sent in parts of the suggested size, finished and polled to `done`; the progress
   callback sees rising shares and the stages "Compressing", "Sending to the farm", "Reading the file on
   the farm".
3. A part that fails with a dropped connection resumes from the offset the server reports.
4. The cancel callback stops the send between parts and returns a cancelled status.
5. A farm error (413 with a message) ends the send with that message.
6. `verify_job` checks `farm/info` and sends nothing.
7. `farm/info` answering 404 sends the plain gcode in one request to `api/files/local`.
8. The temporary file is gone after success, failure and cancel.
9. The agent's connection reports up for a right key and failed for 403, and reports one device named
   after the profile.

Then the agent: `get_agent_info`, the callbacks it stores, `connect_printer`, discovery of the one device,
`start_send_gcode_to_sdcard` and `start_local_print` (the latter with `print=true`).

### Task 4: notices and strings (test first)

**Files:** `packages/orca-plugin/plastic_barrel_orca.py`, its tests

- The notification after a send for `waiting`, `version_added` and `already`, with **Open the farm**.
- The newer-version notice once per run when `farm/info` names a newer version; none when equal or older.
- The old-farm notice once per run on the fallback.
- English and Ukrainian strings picked by `language`; a test that every key has both.

### Task 5: serving the plugin

**Files:** `Dockerfile`, `packages/api/src/routes/` (the download route), `packages/web/src/features/files/SlicerEndpoint.tsx`,
the message catalogs, `docs/guide/slicer-upload.md`, a new `docs/guide/orcaslicer-plugin.md`

- The image copies `plastic_barrel_orca.py` next to the server; the server reads its version from the
  header at start and answers it in `farm/info`.
- `GET /api/slicer-plugins/orcaslicer` (needs `files.upload`) downloads it; test the permission and the
  header.
- The address dialog shows **Download the plugin for OrcaSlicer 2.5** and the steps of the spec's "Setting
  up", including the line about other printers and OrcaSlicer's "Moonraker" agent. Follow
  `docs/design/style-guide.md` and its Review section at 1728, 1440, 390 and 375. `pnpm i18n:extract`.
- The guide page: install, the three switches, what Send does, the fallback, updating.

### Task 6: by hand against OrcaSlicer 2.5.1

Run `pnpm dev:server` (with `PB_PRINT_WRITE_HOSTS=127.0.0.1`) and OrcaSlicer 2.5.1 with the plugin. Check
and write down in the pull request each point of the spec's "Not verified" that release 1 touches:
the file the agent gets and its plate number, the host with a path, the progress stages, the Print dialog,
the Device tab. Send a gcode over 100 MB. Fix what differs and update the spec where OrcaSlicer behaves
otherwise than written.

## Release 2: plate links

### Task 7: links in the database (test first)

**Files:** a migration with the next free number on `origin/main`, `packages/db/src/`, `docs/schema.md`

- `slicer_plate_links` and `plate_uploads.slicer_plate` as the spec says, with `describeTable`.
- A repository: find by key, make or move, remove, list by plate. Tests: the unique key, the cascades from
  plate and profile, `made_by` set null when the user goes.
- `pnpm docs:schema`.

### Task 8: lookup and the finish rules (test first)

**Files:** `packages/api/src/routes/` (`farm/plate-links/lookup`, the session body), `packages/api/src/uploads.ts`

Tests:

1. The lookup answers the linked plate, the proposal by file name and objects, and the profile's plates.
2. A linked target with `autoVersion` and an unchanged shape becomes the next version with maps copied, with
   `plateAutoVersion` off.
3. The same with five objects instead of four waits with the plate picked and the reason.
4. Without `autoVersion` the file waits with the plate picked.
5. A new plate's name with every object resolving makes the plate and version 1, with products found by
   parts and no tags; with one object unresolved it waits with the name filled in.
6. `remember` makes a link, and moves an existing one; without it nothing changes.
7. An owner without `files.confirm`: `target`, `autoVersion` and `remember` ignored, the linked plate
   proposed.
8. Confirming a waiting upload with `rememberSlicerPlate` makes or moves the link; for a new plate, on the
   plate made.

Reuse `autoVersionFits` and the auto-version path of `UploadService`; reuse the part matching of the
confirmation for the new plate. `pnpm api:generate`.

### Task 9: the farm's screens

**Files:** the **Link the file** dialog, the plate page, the routes `GET /api/plates/{id}/slicer-links` and
`DELETE /api/slicer-plate-links/{id}`, the message catalogs

- **Link the file**: "From plate 1 of Cat wand", the **Remember for this slicer plate** box, **Remove the
  link**.
- The plate page: "Linked slicer plates" under the name, remove for `files.confirm`.
- Style guide and its Review section on the rendered screens; `pnpm i18n:extract`.

### Task 10: the plugin's window (test first)

**Files:** `packages/orca-plugin/plastic_barrel_orca.py`, its tests

- Reading the project name, the plate key and the object names from the `.gcode.3mf`.
- The window's HTML (inline, OrcaSlicer theme variables), shown through `orca.host.ui.create_window`
  with `WINDOW_MODAL` (OrcaSlicer 2.5.1 has no `show_dialog`) only when `canConfirm`; its answer becomes `slicerPlate`, `target`, `autoVersion`, `remember` in the session
  body; Escape cancels the send.
- Tests with the fake `show_dialog`: first send without a link, a linked send, a changed target without
  and with **Remember**, a new plate, **Decide on the farm**, `canConfirm` false.
- By hand in OrcaSlicer 2.5.1: the window's look in light and dark themes, Enter and Escape.

## Release 3: the project

### Task 11: project routes under the address (test first)

**Files:** `packages/api/src/routes/plate-projects.ts` or the `farm/` module, its tests

- `farm/plate-versions/<id>/project/sessions` and `farm/uploads/<id>/project/sessions`, as the project
  design's session routes, acting as the address's owner; only for a version or upload that came through
  this address (404 otherwise).
- Tests: attached to a version with `accept=mismatch`; to a waiting upload and moved on confirmation; an
  `already` version with a project keeps it.

### Task 12: the plugin sends the project (test first)

**Files:** `packages/orca-plugin/plastic_barrel_orca.py`, its tests

- The export queued on the UI thread through the stored `queue_on_main` callback, waited for up to 60
  seconds; the fake runs the task on another thread to prove the wait.
- After `done`, the project in parts to the version or the upload; the failure notice when the export or
  the send fails, the gcode kept.
- The setting **Send the project with each plate** in the capability's configuration, on by default.
- By hand in OrcaSlicer 2.5.1: a project with unsaved changes arrives with them; the export from the job
  thread works (the last "Not verified" point).

## Review focus

- The key check before any body on every `farm/` route (Task 1, test 1 and 8).
- Limits on the plain size and the gunzip limit: a small gzip must not fill the disk (Task 1, test 4).
- A send from someone without `files.confirm` never makes a version or a link (Task 8, test 7).
- The plugin never leaves its temporary files behind (Task 3, test 8).
