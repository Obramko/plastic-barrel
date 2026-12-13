# Cameras in other apps Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fluidd, Mobileraker and other apps show a camera through the farm with a per-camera key in the URL, and the farm holds the camera's light while that stream is open.

**Architecture:** The Moonraker adapter tells the farm's own webcam entries (path `/api/camera-feeds/`) apart from cameras and gets four guarded writes. A core `CameraFeedService` keeps one feed per printer and camera in a new `camera_feeds` table, writes or removes the entries and swaps Fluidd's camera. Public routes relay the stream and the picture by key through the camera proxy and hold a server lease on the camera's lights. A section on the farm settings' Lights tab lists every camera with its feed status.

**Tech Stack:** TypeScript, Fastify + TypeBox, Kysely/PostgreSQL, React + TanStack Query + Lingui, vitest, the Moonraker simulator.

**Spec:** `docs/superpowers/specs/2026-12-13-camera-feeds-design.md` and ADR 0023.

## Global Constraints

- The URL path prefix is exactly `/api/camera-feeds/`; stream `/api/camera-feeds/<key>/stream`, picture `/api/camera-feeds/<key>/snapshot`.
- A key is 32 random bytes as base64url (`randomBytes(32).toString('base64url')`), stored as it is.
- The entry: name `<camera> (farm)`, `service: 'mjpegstreamer'`, `enabled: true`, rotation, flips and aspect ratio copied from the camera.
- Fluidd's value: Moonraker database namespace `fluidd`, key `webcams.activeWebcam`, a uid or `all`.
- The public routes send `Access-Control-Allow-Origin: *` and `Cache-Control: no-store`; an unknown key is 404 `camera_not_found` with no other detail.
- The stream lease: purpose `camera_feed`, renewed every 15 s, released on close; no idle or time limit. The picture: `withCameraLight` with purpose `camera_feed_snapshot`.
- The list and its actions need `lights.manage`.
- The farm writes into a printer only on a person's action, on connect (a pending write or removal), or on a change of the public address; it never re-adds an entry removed on the printer, never retries a failed write, never removes a leftover by itself.
- Migration number: the next free one on `main` when the PR opens (0153 today). Every column gets a description; run `pnpm docs:schema`.
- No real products, names or hosts; examples use cats (Mittens, Whiskers, `Cam`, `Toolhead`).
- Tests: `nice -n 19 pnpm exec vitest run <path> --maxWorkers=1`; typecheck per touched package. No full `pnpm check`.

## Review Focus

1. A farm entry in the webcam list never becomes a camera (no self-relay), on any host and when only the snapshot URL is the farm's. Test in Task 1.
2. Turn off while the printer is offline: the key answers 404 at once, before the entry is gone. Test in Task 5.
3. A viewer that leaves before the first frame, or a camera that refuses, leaves no lease behind. Test in Task 6.
4. No public address (`publicUrl` empty and no `PB_WEB_URL`): turn on answers 409 `public_url_missing` and writes nothing. Test in Task 6.
5. A printer with no Fluidd value (`get_item` fails, namespace missing): the entry is written, Fluidd is left alone, the feed is `on`, not `failed`. Test in Task 5.

---

### Task 1: The adapter tells farm entries apart from cameras

**Files:**
- Modify: `packages/core/src/camera.ts` (types and path helpers), `packages/core/src/adapter.ts:43` (event), `packages/core/src/index.ts` (exports)
- Modify: `packages/adapter-moonraker/src/normalize.ts` (`camerasFrom`, new `farmWebcamsFrom`), `packages/adapter-moonraker/src/adapter.ts` (`#refreshCameras` and the `notify_webcams_changed` handler)
- Test: `packages/core/src/camera.test.ts` (create), `packages/adapter-moonraker/src/normalize.test.ts`

**Interfaces:**
- Produces in `@plastic-barrel/core`:
  - `export const CAMERA_FEED_PATH = '/api/camera-feeds/';`
  - `export function feedKeyOf(url: string | null): string | null` — the key when the URL's path is `/api/camera-feeds/<key>/stream` or `/snapshot` on any host, else null.
  - `export interface FarmWebcam { uid: string | null; name: string; key: string }`
  - `Camera` gains `uid?: string` (Moonraker's uid of the entry; absent on old Moonraker).
  - `AdapterEvent` `cameras` becomes `{ type: 'cameras'; cameras: Camera[]; farmWebcams: FarmWebcam[] }`.
- Produces in `adapter-moonraker`: `farmWebcamsFrom(answer: unknown): FarmWebcam[]`; `camerasFrom` leaves out every entry whose stream or snapshot URL has a feed key.

- [ ] **Step 1: Failing tests.** `camera.test.ts`: `feedKeyOf('https://farm.catfarm.example/api/camera-feeds/abc_-1/stream')` is `'abc_-1'`; same for `http://10.0.0.5:18080/api/camera-feeds/abc/snapshot`; `/webcam/?action=stream`, `/api/camera-feeds/abc/other`, `/api/camera-feeds//stream` and `null` give null. `normalize.test.ts`: a list with `Cam` (direct, uid `u1`) and `Cam (farm)` (stream on the farm, uid `u2`) gives `camerasFrom` → only `Cam` with `uid: 'u1'`; `farmWebcamsFrom` → `[{ uid: 'u2', name: 'Cam (farm)', key: 'k' }]`; an entry whose only farm URL is `snapshot_url` is also left out of the cameras and listed as farm entry.
- [ ] **Step 2: Run, expect FAIL** (`feedKeyOf` not exported). `nice -n 19 pnpm exec vitest run packages/core/src/camera.test.ts packages/adapter-moonraker/src/normalize.test.ts --maxWorkers=1`
- [ ] **Step 3: Implement.** Parse with `new URL(raw, 'http://x')`, match `^/api/camera-feeds/([A-Za-z0-9_-]+)/(stream|snapshot)$`. `camerasFrom` reads `uid` as text. The adapter sends both lists in the one `cameras` event; fix every place that builds that event (simulator-backed tests, `farm.test.ts` fakes) to send `farmWebcams: []`.
- [ ] **Step 4: Run, expect PASS**, plus `pnpm --filter @plastic-barrel/core typecheck` and `pnpm --filter @plastic-barrel/adapter-moonraker typecheck`.
- [ ] **Step 5: Commit** `feat(adapter-moonraker): tell the farm's own webcam entries apart from cameras`.

### Task 2: Guarded writes for webcam entries and Fluidd's camera

**Files:**
- Modify: `packages/adapter-moonraker/src/write-guard.ts` (`GuardedPrinter`, `rpc`), `packages/adapter-moonraker/src/adapter.ts` (four methods), `packages/core/src/adapter.ts` (optional methods on the adapter interface)
- Modify: `packages/moonraker-sim/src/sim.ts` (answers `server.webcams.post_item`, `server.webcams.delete_item`, `server.database.get_item`, `server.database.post_item` for namespace `fluidd`)
- Test: `packages/adapter-moonraker/src/write-guard.test.ts`, `packages/adapter-moonraker/src/adapter.test.ts` (against the simulator)

**Interfaces:**
- Consumes: `FarmWebcam`, `feedKeyOf` (Task 1).
- Produces on the core adapter interface (all optional, like `heatersOff?`):
  - `writeFarmWebcam?(entry: FarmWebcamWrite): Promise<string>` — returns the entry's uid.
  - `deleteFarmWebcam?(uid: string): Promise<void>`
  - `fluiddCamera?(): Promise<string | null>` — null when Moonraker has no value.
  - `setFluiddCamera?(value: string): Promise<void>`
  - `export interface FarmWebcamWrite { uid: string | null; name: string; streamUrl: string; snapshotUrl: string; rotation: CameraRotation; flipHorizontal: boolean; flipVertical: boolean; aspectRatio: string | null }` in `core/src/camera.ts`. With a uid it updates that entry and sends only the fields given.
- `GuardedPrinter` gains `farmWebcamUids?: ReadonlySet<string>`: the uids of farm entries the adapter last read.

- [ ] **Step 1: Failing guard tests.** Allowed: `post_item` whose `stream_url` and `snapshot_url` both have a feed key and no uid; with a uid in `farmWebcamUids`. Refused (`WriteRefusedError`): `post_item` with a direct URL; with a uid not in `farmWebcamUids`; `delete_item` of a uid not in it; `database.post_item` with another namespace, another key, or a non-string value; `database.get_item` of another namespace or key (only if `get_item` is not already in `READ_ONLY_METHODS`; if it is, leave reads as they are).
- [ ] **Step 2: Failing adapter test** against the simulator: write a farm entry for Mittens's `Cam` → the next `cameras` event lists it in `farmWebcams` with the uid returned; `fluiddCamera()` is null on a fresh simulator; after `setFluiddCamera(uid)` it returns that uid; `deleteFarmWebcam(uid)` removes it.
- [ ] **Step 3: Run, expect FAIL.** `nice -n 19 pnpm exec vitest run packages/adapter-moonraker/src/write-guard.test.ts packages/adapter-moonraker/src/adapter.test.ts --maxWorkers=1`
- [ ] **Step 4: Implement.** The adapter keeps the farm uids from its last webcam read and passes them in `GuardedPrinter`. `fluiddCamera` treats a Moonraker error (namespace or key missing) as null. The simulator gives new entries a random uid and broadcasts `notify_webcams_changed`.
- [ ] **Step 5: Run, expect PASS;** typecheck `adapter-moonraker`, `moonraker-sim`, `core`.
- [ ] **Step 6: Commit** `feat(adapter-moonraker): write the farm's webcam entries and Fluidd's camera through the guard`.

### Task 3: The farm keeps each printer's farm entries and reaches its writes

**Files:**
- Modify: `packages/core/src/farm.ts` (entry state, the `cameras` event at line ~3146, two methods), `packages/core/src/hooks.ts` (one hook)
- Test: `packages/core/src/farm.test.ts`

**Interfaces:**
- Consumes: Task 1 event, Task 2 adapter methods.
- Produces on `FarmRuntime`:
  - `farmWebcams(printerId: string): FarmWebcam[] | null` — null for an unknown printer.
  - `farmWebcamWriter(printerId: string): FarmWebcamWriter | null` — null when the printer is unknown, offline or its adapter lacks the four methods. `interface FarmWebcamWriter { write(entry: FarmWebcamWrite): Promise<string>; remove(uid: string): Promise<void>; fluiddCamera(): Promise<string | null>; setFluiddCamera(value: string): Promise<void> }`.
- Produces on `FarmHooks`: `farmWebcamsChanged: AsyncParallelHook<[{ printerId: string; webcams: FarmWebcam[] }]>`, called when the list differs from the one before, and once after each connection's first read.
- Keys never enter `PrinterView`.

- [ ] **Step 1: Failing test:** a fake adapter sends `cameras` with one farm entry → `farmWebcams(id)` returns it and `farmWebcamsChanged` fired once; the same list again fires nothing; `printer.cameras` in the view does not contain it; `farmWebcamWriter` is null while the printer is offline.
- [ ] **Step 2: Run, expect FAIL.** `nice -n 19 pnpm exec vitest run packages/core/src/farm.test.ts -t "farm webcam" --maxWorkers=1`
- [ ] **Step 3: Implement** next to the `cameras` branch; compare with a small `sameFarmWebcams`.
- [ ] **Step 4: Run, expect PASS;** core typecheck.
- [ ] **Step 5: Commit** `feat(core): keep each printer's farm webcam entries apart from its cameras`.

### Task 4: The `camera_feeds` table and its repository

**Files:**
- Create: `packages/db/src/migrations/0153-camera-feeds.ts`, `packages/db/src/camera-feeds.ts`
- Modify: `packages/db/src/migrations.ts` (register), `packages/db/src/database.ts` (table type), `packages/db/src/index.ts`, `docs/schema.md` (regenerated)
- Test: `packages/db/src/camera-feeds.test.ts`

**Interfaces:**
- Table `camera_feeds`: `id uuid pk`, `printer_id uuid not null references printers on delete cascade`, `camera text not null`, `key text unique null` (null while waiting to be removed), `state text not null` (`pending_write` | `written` | `pending_remove`), `uid text null`, `failure text null`, `created_by uuid null references users on delete set null`, `created_at timestamptz not null`; unique (`printer_id`, `camera`).
- Produces: `class CameraFeedRepository` with `list(): Promise<CameraFeedRecord[]>`, `byKey(key: string): Promise<CameraFeedRecord | null>`, `create(input: { printerId; camera; key; createdBy: string | null; at: Date }): Promise<CameraFeedRecord>`, `update(id: string, changes: Partial<Pick<CameraFeedRecord, 'key' | 'state' | 'uid' | 'failure'>>): Promise<void>`, `delete(id: string): Promise<void>`. `CameraFeedRecord` mirrors the columns in camelCase.

- [ ] **Step 1: Failing repository test** (needs `pnpm db:up`): create, `byKey`, update to `pending_remove` with `key: null` makes `byKey` null, a second create for the same printer and camera rejects, deleting the printer deletes the feed.
- [ ] **Step 2: Run, expect FAIL.** `nice -n 19 pnpm exec vitest run packages/db/src/camera-feeds.test.ts --maxWorkers=1`
- [ ] **Step 3: Implement** like `packages/db/src/lights.ts`; `describeTable` for every column.
- [ ] **Step 4: Run, expect PASS;** `pnpm docs:schema`; db typecheck.
- [ ] **Step 5: Commit** `feat(db): store the farm's camera feeds`.

### Task 5: `CameraFeedService` in core

**Files:**
- Create: `packages/core/src/camera-feeds/status.ts`, `packages/core/src/camera-feeds/fluidd.ts`, `packages/core/src/camera-feeds/service.ts`, `packages/core/src/camera-feeds/index.ts`
- Modify: `packages/core/src/index.ts`, `packages/core/src/hooks.ts` (`cameraFeedsChanged: AsyncParallelHook<[{ printerId: string }]>`)
- Test: `status.test.ts`, `fluidd.test.ts`, `service.test.ts` in the same folder

**Interfaces:**
- Consumes: `FarmRuntime.farmWebcams`, `farmWebcamWriter`, `printerView`s (cameras with `uid`, `streamFormat`, online state), `farmWebcamsChanged` and `printerUpdated` hooks, a store with the Task 4 repository's methods, `publicUrl: () => Promise<string | null>`, `Clock`.
- Produces:
  - `type CameraFeedStatus = 'off' | 'not_mjpeg' | 'waiting' | 'on' | 'removed_on_printer' | 'camera_gone' | 'removing' | 'failed'`.
  - `function feedStatus(input: { camera: Camera | null; feed: CameraFeedRecord | null; online: boolean; entries: FarmWebcam[] }): CameraFeedStatus` — pure.
  - `function fluiddAfterAdd(active: string | null, directUid: string | null, farmUid: string): string | null` → `farmUid` when `active === directUid`, else null (leave it).
  - `function fluiddAfterRemove(active: string | null, farmUid: string, directUid: string | null): string | null` → `directUid ?? 'all'` when `active === farmUid`, else null.
  - `interface CameraFeedRow { printerId: string; printerName: string; camera: string; status: CameraFeedStatus; failure: string | null }` and `interface LeftoverWebcam { printerId: string; printerName: string; uid: string; name: string }`.
  - `class CameraFeedService` with `start(): void`, `list(): Promise<{ rows: CameraFeedRow[]; leftovers: LeftoverWebcam[]; publicUrlSet: boolean }>`, `turnOn(printerId: string, camera: string, by: string | null): Promise<CameraFeedRow>`, `turnOff(printerId: string, camera: string): Promise<void>`, `turnOnAll(by: string | null): Promise<void>`, `removeLeftover(printerId: string, uid: string): Promise<void>`, `byKey(key: string): Promise<{ printerId: string; camera: string } | null>` (only `written` or `pending_write` feeds), `publicUrlChanged(): Promise<void>`.
  - `class CameraFeedError extends Error` with `code: 'printer_not_found' | 'camera_not_found' | 'not_mjpeg' | 'public_url_missing' | 'webcam_not_found'`.
- Behaviour (spec sections 5–7): turn on creates the key, then writes at once when a writer exists (`state: 'written'`, uid kept, Fluidd swapped) or leaves `pending_write`; a leftover named `<camera> (farm)` is written over through its uid. Turn off sets `key: null`; with a writer it removes the entry, swaps Fluidd back and deletes the row; without one it keeps `pending_remove`. On `farmWebcamsChanged` after a connection: write `pending_write`, remove `pending_remove`, rewrite the URLs of `written` feeds whose URLs differ from the current public address. A write that throws stores its message in `failure` and keeps the state; nothing retries. Each change calls `cameraFeedsChanged`.

- [ ] **Step 1: Failing pure tests.** `status.test.ts`, one case per status: no feed and an MJPEG camera → `off`; a WebRTC camera → `not_mjpeg`; `pending_write` offline → `waiting`; `written` with its key in `entries` → `on`; `written` online, key not in `entries` → `removed_on_printer`; feed whose camera is gone → `camera_gone`; `pending_remove` → `removing`; `failure` set → `failed`. `fluidd.test.ts`: `fluiddAfterAdd('u1','u1','f1')` is `'f1'`; `('all','u1','f1')` and `(null,'u1','f1')` are null; `fluiddAfterRemove('f1','f1','u1')` is `'u1'`; `('f1','f1',null)` is `'all'`; `('u3','f1','u1')` is null.
- [ ] **Step 2: Failing service tests** with an in-memory store and a fake farm:
  - turn on Whiskers `Toolhead` online, Fluidd on `Toolhead`'s uid → one write with name `Toolhead (farm)`, URLs `https://farm.catfarm.example/api/camera-feeds/<key>/stream` and `/snapshot`, rotation copied; Fluidd set to the new uid; row `on` after the farm entry arrives.
  - Review Focus 5: `fluiddCamera()` rejects → the write stands, Fluidd untouched, status not `failed`.
  - Review Focus 2: turn off while offline → `byKey(oldKey)` null at once; on connect the entry is removed and the row deleted.
  - Review Focus 4: `publicUrl` null → `turnOn` rejects `public_url_missing`, no row, no write.
  - a leftover `Toolhead (farm)` with an unknown key → turn on writes with its uid; `removeLeftover` removes only that uid; nothing removes it by itself.
  - an entry removed on the printer stays `removed_on_printer` across a reconnect (no write).
  - `publicUrlChanged` rewrites only the two URLs of a `written` feed, keeping its key.
- [ ] **Step 3: Run, expect FAIL.** `nice -n 19 pnpm exec vitest run packages/core/src/camera-feeds --maxWorkers=1`
- [ ] **Step 4: Implement.** Work on one printer at a time (a promise chain per printer id), so a connect and a button press do not write twice.
- [ ] **Step 5: Run, expect PASS;** core typecheck.
- [ ] **Step 6: Commit** `feat(core): keep the farm's camera feeds written on the printers`.

### Task 6: API: the list, its actions and the public stream

**Files:**
- Create: `packages/api/src/routes/camera-feeds.ts`, `packages/api/src/camera-feeds.ts` (builds the service from the repository, the farm and `SettingsService`)
- Modify: `packages/api/src/app.ts` (wire it next to `cameraRoutes` at ~1242; `settings.onChange` → `publicUrlChanged` when the farm value changed), `packages/api/src/events.ts` (`{ type: 'camera_feeds.changed'; printerId: string }` to clients with `lights.manage`), `packages/sdk/openapi.json` and types (`pnpm api:generate`), `docs/api/permissions.md` (the `lights.manage` row names the new routes)
- Test: `packages/api/src/routes/camera-feeds.test.ts`

**Interfaces:**
- Consumes: `CameraFeedService` (Task 5), `CameraProxy.watch/snapshot`, `LightService.cameraLightDeps()`, `withCameraLight`.
- Routes, all tag `lights`:
  - `GET /api/camera-feeds` → `{ rows, leftovers, publicUrlSet }`. `lights.manage`.
  - `PUT /api/camera-feeds/{printerId}/{camera}` → 200 row; 404 `printer_not_found` / `camera_not_found`; 409 `not_mjpeg` / `public_url_missing`. `lights.manage`.
  - `DELETE /api/camera-feeds/{printerId}/{camera}` → 204. `lights.manage`.
  - `POST /api/camera-feeds/turn-on-all` → 204. `lights.manage`.
  - `DELETE /api/printers/{printerId}/farm-webcams/{uid}` → 204; 404 `webcam_not_found`. `lights.manage`.
  - `GET /api/camera-feeds/{key}/stream` and `/snapshot`: `config.permission: null`, key pattern `^[A-Za-z0-9_-]{43}$`.
- The stream handler: find the feed by key, then the enabled MJPEG camera as `cameraRoutes.find` does (extract that helper and share it); open `openSystemLease({ printerId, camera, purpose: 'camera_feed' })`; renew every 15 s with the deps' `schedule`; release on `close`, on a refused camera and on a viewer who left before the first frame.

- [ ] **Step 1: Failing route tests:** unknown key → 404 with `access-control-allow-origin: *`; a known key streams frames from the simulator with `cache-control: no-store` and the CORS header; while the stream is open the light service holds one lease for that camera, and after the client closes it holds none (Review Focus 3, also for a viewer that closes before the first frame); a snapshot by key runs through `withCameraLight`; the manage routes answer 403 without `lights.manage`; `PUT` with no public address → 409 `public_url_missing`.
- [ ] **Step 2: Run, expect FAIL.** `nice -n 19 pnpm exec vitest run packages/api/src/routes/camera-feeds.test.ts --maxWorkers=1`
- [ ] **Step 3: Implement**; `pnpm api:generate`.
- [ ] **Step 4: Run, expect PASS;** `pnpm exec vitest run packages/api/src/routes/cameras.test.ts packages/api/src/routes/camera-leases.test.ts` still pass; api typecheck; `pnpm api:generate --check`.
- [ ] **Step 5: Commit** `feat(api): watch a camera by its feed key, with the light on`.

### Task 7: The "Cameras in other apps" section

**Files:**
- Create: `packages/web/src/features/settings/CameraFeeds.tsx`, `packages/web/src/app/cameraFeeds.ts` (query, mutations)
- Modify: `packages/web/src/features/settings/LightsTab.tsx` (section after Shared lights, only with `lights.manage`), `packages/web/src/app/events.ts` (`camera_feeds.changed` invalidates the query), `packages/web/src/i18n/locales/*/messages.po` (`pnpm i18n:extract`, Ukrainian filled in)
- Test: `packages/web/src/features/settings/CameraFeeds.test.tsx`

**Interfaces:**
- Consumes: Task 6 routes through the SDK client (`useApi`).
- Copy (English; Ukrainian on «ви» from the catalog, terms per the style guide):
  - Section title `Cameras in other apps`; lead `Fluidd, Mobileraker and other apps can show these cameras through the farm. The light stays on while one of them shows the camera.`
  - Statuses: `On`, `Off`, `Waiting for the printer`, `Removed on the printer`, `Camera is gone`, `Removing when the printer is back`, `Could not write to the printer`, `Not MJPEG, cannot be relayed`.
  - Buttons: `Turn on`, `Turn off`, `Turn on for all`, `Remove` (leftover). Leftover row: `Old farm entry, does not work`.
  - No public address: `Set the farm's public address first.` with a link to where it is set; buttons disabled.
- Rows: `<printer> · <camera>`, grouped by printer in farm order; leftovers under their printer. Follow `docs/design/style-guide.md`; on a phone the button goes under the status.

- [ ] **Step 1: Failing component tests:** rows and statuses render from a mocked answer; `Turn on` sends `PUT` for that printer and camera; `Turn on for all` sends the `POST`; no public address shows the note and disabled buttons; a `not_mjpeg` row has no button; without `lights.manage` the section is absent.
- [ ] **Step 2: Run, expect FAIL.** `nice -n 19 pnpm exec vitest run packages/web/src/features/settings/CameraFeeds.test.tsx --maxWorkers=1`
- [ ] **Step 3: Implement;** `pnpm i18n:extract`, fill in Ukrainian; `pnpm i18n:check`.
- [ ] **Step 4: Run, expect PASS;** web typecheck; `pnpm colours:check`.
- [ ] **Step 5: Render and review.** `pnpm dev:sim`, a server with its own database and the simulator printers, `pnpm dev:web`; look at the section at desktop and phone width and run the style guide's Review section on it.
- [ ] **Step 6: Commit** `feat(web): list cameras for other apps on the lights tab`.

### Task 8: User documentation and the screenshot

**Files:**
- Create: `docs/user/en/getting-started/cameras-in-other-apps.md`, `docs/user/uk/getting-started/cameras-in-other-apps.md`
- Modify: the getting-started index or the page that lists its pages in both languages; `tools/doc-screenshots/shots.ts` (shot `camera-feeds`, route `/settings?tab=lights`, desktop, crop to `role=region[name=/^(Cameras in other apps|<Ukrainian title>)$/]`, prepared by turning on one simulator camera through the API)
- Create: `docs/user/screenshots/en/camera-feeds.png`, `docs/user/screenshots/uk/camera-feeds.png` (`pnpm docs:screenshots --only camera-feeds`)

- [ ] **Step 1: Write the English page:** why (an enforced light goes off when you watch in Fluidd), how to turn a camera on, the public address it needs, what you see in Fluidd (`Cam (farm)` chosen for you), Mobileraker (pick `Cam (farm)` once on the phone), the light (on while the stream is open, no limit; a hidden Fluidd tab lets it go), the key (anyone who reads the printer's settings can watch that one camera; Turn off stops it), leftovers. Cats only.
- [ ] **Step 2: Write the Ukrainian page** with names from the Ukrainian catalog, «ви»; `pnpm docs:user --stamp docs/user/uk/getting-started/cameras-in-other-apps.md`.
- [ ] **Step 3: Take the shots;** `pnpm docs:user --check` passes.
- [ ] **Step 4: Commit** `docs(user): watch a camera in Fluidd and Mobileraker through the farm`.

### Task 9: Hand-over checks

- [ ] `pnpm check:changed` under `nice -n 19` passes (no full `pnpm check`; the coordinator runs it).
- [ ] Copy `.private-terms` from the main checkout if missing; `node tools/private-terms/check.ts --staged` is clean; check the PR body by hand.
- [ ] Rebase on `origin/main`; if 0153 is taken, renumber the migration, rerun `pnpm docs:schema`.
- [ ] Open the PR to `main`; the body ends with the AI disclosure line.
