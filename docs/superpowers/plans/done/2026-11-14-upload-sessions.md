# Uploads in parts: plan

Spec: `docs/superpowers/specs/2026-11-14-upload-sessions-design.md` (backlog F84).

Each step starts with a failing test.

1. **`FileStore.ensureRoom(bytes)`** (`packages/db/src/files/store.ts`): the existing reserve check made
   public, for the disk backend that holds `tmp/`. **`DiskBackend.tempDir`** made public.
2. **`UploadSessions`** (`packages/api/src/upload-sessions.ts`), no Fastify in it:
   - `open({ owner, permission, sizeBytes, head?, finish })` checks room (declared sizes of open sessions
     count), creates `tmp/sessions/<id>`;
   - `append(id, owner, offset, stream)`: stops a part still writing, checks the offset, appends while
     counting, refuses bytes past the size, runs the head check once the head is in;
   - `finish(id, owner)`: every byte in, state `processing`, runs the consumer's `finish` in the
     background, state `done` with its answer or `failed` with code, message and status; deletes the bytes;
   - `get(id, owner)`, `sweep()` for sessions idle over an hour, `stop()`.
   Tests: offsets, wrong offset, past size, head refusal, owner check, finish answers, sweep with a
   `FakeClock`, an interrupted part keeps its bytes, a new part stops the old one.
3. **Routes** (`packages/api/src/routes/upload-sessions.ts`): `GET`, `PATCH ?offset=`, `POST …/finish`;
   permission re-checked each time. Gcode opens its session at `POST /api/uploads/sessions` in
   `routes/uploads.ts`, finishing through `storeGcode` and `UploadService.receive`. Wire into `app.ts`
   and `test-app.ts`; hourly sweep in `main.ts`.
   Test: a gcode three parts long goes through the API and becomes a waiting upload, the same as one
   request; a bgcode head ends the session with 415.
4. **SDK**: `pnpm api:generate`.
5. **Web** (`packages/web/src/features/files`): `sendFile` sends a file over one part through a
   session, with retries from the server's offset, and reports progress; the upload button shows
   "Sending {name}, {n}%". `pnpm i18n:extract`, Ukrainian messages.
6. **Docs**: the file storage design points to the new spec; the slicer limit is said where the slicer
   address is documented.
