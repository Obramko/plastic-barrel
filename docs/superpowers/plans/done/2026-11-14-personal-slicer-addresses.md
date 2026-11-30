# Personal slicer addresses Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every slicer address belongs to one person and one printer profile, and a file sent through it
is recorded as sent by that person.

**Architecture:** `slicer_endpoints` gains `user_id`; the repository and routes scope every address to
its owner; the slicer routes pass the owner as the upload's sender. Plate versions expose the sender's
username, and the web shows it in a new column and in the waiting file's origin line.

**Tech Stack:** Kysely + PostgreSQL migrations, Fastify + TypeBox, React + Lingui, vitest.

**Spec:** `docs/superpowers/specs/2026-11-14-personal-slicer-addresses-design.md`

## Global Constraints

- The screens stay as they are apart from the menu entry, the read-only page and the **Sent by** column.
- Keys: 32 random bytes in base64url, shown once, stored as SHA-256 hex; never in a response list.
- `files.upload` is the only permission an address needs; `slicer.keys` leaves the code, the roles and the tokens.
- Examples use cats and cat toys. Ukrainian UI strings use the catalog's formal address.

## Review Focus

- An owner who loses `files.upload` keeps a working key: the slicer routes must check the permission on
  every request (Task 2 test "an address stops working when its owner loses files.upload").
- Another person's address id in `POST /api/slicer-endpoints/:id/key` or `DELETE`: must answer 404 and
  change nothing (Task 2 test "a person cannot replace or delete another person's address").
- A version with two uploads linked to it, or none: `sentByName` must be one name or null, never a
  duplicate row (Task 3 test).
- A read-only visitor of **Printer models** must not see edit, delete, add, import or picture controls
  (Task 4 test).
- The migration on a database with addresses and uploads linked to them must keep the uploads (Task 1
  migration test).

---

### Task 1: Owner on the address (database)

**Files:**
- Create: `packages/db/src/migrations/0093-personal-slicer-addresses.ts`, `packages/db/src/migrations/personal-slicer-addresses.test.ts`
- Modify: `packages/db/src/migrations.ts`, `packages/db/src/database.ts` (`SlicerEndpointsTable.user_id: string`), `packages/db/src/slicer-endpoints.ts`, `packages/db/src/slicer-endpoints.test.ts`, `docs/schema.md`

**Interfaces:**
- Produces: `SlicerEndpoint.userId: string`; `create(printerProfileId: string, userId: string)`;
  `list(userId: string): Promise<SlicerEndpoint[]>`; `replaceKey(id, userId, at)` and `delete(id, userId)`
  that touch only the owner's row (null / false otherwise); `verify(segment, key)` unchanged in shape.
  `byProfile` goes (unused).

- [ ] Migration test: before 0093, insert an endpoint and an upload linked to it, roles and a token holding
  `slicer.keys`; after migrating, `slicer_endpoints` is empty, the upload remains with
  `slicer_endpoint_id` null, no role or token holds `slicer.keys`, and two users can each insert an
  endpoint for the same profile while one user cannot insert two.
- [ ] Repository tests: two people get different addresses for one profile; a second for the same person
  and profile throws `SlicerEndpointExistsError`; `list(userId)` holds only that person's; `replaceKey` and
  `delete` with another user's id leave the address alone; deleting the user deletes the address.
- [ ] Run `pnpm exec vitest run packages/db/src/slicer-endpoints.test.ts packages/db/src/migrations/personal-slicer-addresses.test.ts`: fail.
- [ ] Migration: delete every row, add `user_id uuid not null references users on delete cascade`, drop
  constraint `slicer_endpoints_printer_profile_id_key`, add unique `slicer_endpoints_profile_user_key
  (printer_profile_id, user_id)`, remove `slicer.keys` from `roles.permissions` and
  `api_tokens.permissions`, describe the new column. Down reverses the schema (deleting rows first).
- [ ] Repository changes, constraint name in `create` updated. Tests pass. `pnpm docs:schema`.
- [ ] Commit.

### Task 2: Addresses scoped to their owner (API)

**Files:**
- Modify: `packages/api/src/routes/slicer-endpoints.ts`, `packages/api/src/routes/slicer.ts`,
  `packages/api/src/routes/printer-models.ts`, `packages/api/src/permissions.ts`, `packages/api/src/app.ts`
  (pass `accounts` to the slicer routes), `packages/api/src/schemas.ts` (descriptions),
  `packages/core/src/builtin-roles.test.ts`, `packages/db/src/roles.test.ts`, `docs/api/permissions.md`
- Test: `packages/api/src/routes/slicer.test.ts`, `packages/api/src/routes/printer-profiles-slicer.test.ts`

**Interfaces:**
- Consumes: Task 1 repository.
- Produces: `endpointOut` unchanged; upload `sentBy` / `sentByName` filled for slicer uploads.

- [ ] Tests: an operator (has `files.upload`) creates an address; a person without `files.upload` gets 403;
  two people's lists hold only their own; "a person cannot replace or delete another person's address"
  (404, old key still works); an upload through Ginger's address has `sentByName: 'ginger'` and the
  `upload_waiting` notification lists Ginger among the recipients; "an address stops working when its
  owner loses files.upload" (403 on version and upload, stores nothing); `GET /api/printer-profiles` shows
  each caller's own address and leaves the field out without `files.upload`.
- [ ] Run `pnpm exec vitest run packages/api/src/routes/slicer.test.ts packages/api/src/routes/printer-profiles-slicer.test.ts`: fail.
- [ ] Routes: `permission: 'files.upload'`, `principal.userId` passed to the repository; slicer routes look
  up the owner with `accounts.getUser(endpoint.userId)` and refuse unless it holds `files.upload`; `by:
  endpoint.userId`. Drop `slicer.keys` from `PERMISSIONS` and the tests that list it.
- [ ] Tests pass; `pnpm --filter @plastic-barrel/api typecheck`; `pnpm api:generate`.
- [ ] Commit.

### Task 3: Who sent a version (API)

**Files:**
- Modify: `packages/db/src/plates.ts` (`StoredPlateVersion.sentByName: string | null`),
  `packages/api/src/routes/plates.ts` (`VersionSchema.sentByName`, `versionOut`)
- Test: `packages/db/src/plates.test.ts` or `packages/api/src/routes/plates.test.ts`

- [ ] Test: a version confirmed from an upload sent by `ginger` lists `sentByName: 'ginger'`; a version from
  an upload without a sender, and one made without an upload, list null; one name per version.
- [ ] Implement with one query over `plate_uploads` joined to `users` for the versions read, first
  non-null sender per version. Tests pass, typecheck, `pnpm api:generate`.
- [ ] Commit.

### Task 4: Web

**Files:**
- Modify: `packages/web/src/app/navItems.tsx`, `packages/web/src/features/models/PrinterModelsView.tsx`,
  `packages/web/src/features/files/describe.tsx`, `packages/web/src/features/files/SlicerEndpoint.tsx`
  (comment), `packages/web/src/features/production/PlateDetail.tsx`,
  `packages/web/src/features/access/permissions.ts`, locales
- Test: `packages/web/src/features/files/SlicerAndVersionFiles.test.tsx`, `packages/web/src/features/models/PrinterModels.test.tsx`, a plate detail test

- [ ] Tests: a person with `files.upload` and `printers.view` but not `printers.manage` sees **Printer
  models** in the menu and on the page the slicer block but no edit, delete, add, import or picture
  controls; the origin line reads "From the slicer, through the Cat Tower 0.4 address, by ginger, …";
  the versions table has a **Sent by** column with `ginger` and "—".
- [ ] Implement: nav entry for `printers.manage` or (`files.upload` and `printers.view`); `canManage` prop
  through the model and profile rows; new message `From the slicer, through the {through} address, by
  {who}, {when}`; column header `Sent by`; remove `slicer.keys` labels. `pnpm i18n:extract`, Ukrainian
  strings («Надіслав», «Зі слайсера, через адресу {through}, від {who}, {when}»), `pnpm i18n:check`.
- [ ] Tests pass, web typecheck, `pnpm colours:check`. Render the plate page and the read-only models page
  and run the style guide's Review section on them.
- [ ] Commit.

### Task 5: Documents

- [ ] Update M2b spec 2.6, {4.6.2} of the farm manager design, `docs/guide/slicer-upload.md` and
  `docs/design/m2b/README.md` where they say one address per profile or `slicer.keys`.
- [ ] `pnpm check:changed`, then commit.
