# Camera Proxy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The browser loads printer camera snapshots and MJPEG streams through the manager's server,
unless a printer's camera access setting says `direct`.

**Architecture:** A `CameraProxy` in `packages/api` fetches snapshots (one-second cache, shared
in-flight fetch) and keeps one upstream MJPEG connection per camera, split into frames and fanned out
to viewers. Two routes expose it. A new setting `cameraAccess` with its own scale (farm, location,
model, profile, printer) resolves in the farm runtime, which now reads the location layer too, and
the printer view carries the value. The web app builds proxy URLs from it.

**Tech Stack:** TypeScript, Fastify, global `fetch` (undici), Node streams, React, Lingui, vitest.

**Spec:** `docs/superpowers/specs/2026-10-25-farm-manager-design.md` 4.9.1, 4.9.3, 4.9.6.

## Global Constraints

- Package sources never call `Date.now()` or `new Date()`; time comes from a `Clock`.
- Snapshot cache: 1 s. Upstream answer timeout: 5 s. Upstream closes 5 s after the last viewer and
  after 15 s without a frame. Largest frame or snapshot: 8 MB.
- Failure answer: `502` with error code `camera_unreachable`.
- Stream answer: `multipart/x-mixed-replace; boundary=pbframe`, `cache-control: no-store`,
  `x-accel-buffering: no`.
- Permission: `printers.view`, session or token.
- Examples and fixtures use cats and cat toys; UI copy in English with Ukrainian catalog entries.
- CSP stays as it is.

## Review Focus

- A camera name with spaces or slashes (`Whisker cam`, `cat/toy`) must round-trip through the URL.
- A viewer that closes its tab mid-frame must not leave the upstream open past the grace period.
- An upstream that answers HTML or a broken multipart body must give `502`, not hang.
- A printer whose camera list changes (new URL) must not keep serving the old upstream to new viewers.
- Server shutdown must close every upstream (no open handles in tests).

---

### Task 1: The `cameraAccess` setting and the location layer

**Files:**
- Modify: `packages/core/src/settings.ts` (new choice `CAMERA_ACCESS = ['server', 'direct']`, scale
  `CAMERA_SCALE = ['farm', 'location', 'model', 'profile', 'printer']`, definition `cameraAccess`
  default `server`, add to `PrinterSettingKey`; `PrinterOverrides` gains `location`;
  `resolvePrinterSettings` reads it)
- Modify: `packages/db/src/settings.ts` (`printerOverrides` takes `locationId` and loads the location
  layer)
- Modify: `packages/api/src/store.ts`, `packages/api/src/printer-files.ts` (pass `locationId`)
- Modify: `packages/core/src/farm.ts` (printer view gets `cameraAccess`), `packages/api/src/schemas.ts`
  (`PrinterView.cameraAccess`, camera descriptions)
- Modify: `packages/api/src/routes/setting-overrides.ts` (a location change refreshes the farm, if it
  does not already)
- Test: `packages/core/src/settings.test.ts`, `packages/db/src/settings.test.ts`,
  `packages/api/src/routes/setting-overrides.test.ts` or `printers.test.ts`

**Interfaces:** Produces `Settings['cameraAccess']: 'server' | 'direct'`, `PrinterView.cameraAccess`.

- [ ] Test: `resolvePrinterSettings` with a location value `direct` and no printer value gives
  `{ value: 'direct', from: 'location' }`; a printer value `server` beats it.
- [ ] Test: `printerOverrides([{ id, modelId, profileId, locationId }])` returns the location's values.
- [ ] Test (api): setting `cameraAccess: 'direct'` on the printer's location makes `GET /api/printers/:id`
  answer `cameraAccess: 'direct'`.
- [ ] Implement, run the three packages' tests and typecheck, commit.

### Task 2: `CameraProxy` service

**Files:**
- Create: `packages/api/src/camera-proxy.ts`, `packages/api/src/mjpeg.ts`
- Test: `packages/api/src/camera-proxy.test.ts`, `packages/api/src/mjpeg.test.ts`

**Interfaces:**
- `class MjpegSplitter { constructor(boundary: string, maxBytes: number); push(chunk: Buffer): Buffer[] }`
  returns the JPEG bodies of the parts completed by `chunk`; throws `CameraUnreachable` on a part over
  `maxBytes`. Uses `Content-Length` when a part has one, else the next boundary.
- `class CameraUnreachable extends Error`
- `class CameraProxy { constructor(deps: { clock: Clock; fetch?: typeof fetch; timeouts?: Partial<Timeouts> });
  snapshot(url: string): Promise<{ type: string; body: Buffer }>;
  watch(url: string): Promise<Viewer>; close(): void }`
- `interface Viewer { stream: Readable; stop(): void }` — `stream` emits whole multipart parts under
  boundary `pbframe`, starting with the latest frame.

- [ ] Tests for the splitter: two frames in one chunk; one frame across three chunks; no
  `Content-Length`; a part over the limit throws.
- [ ] Tests for the proxy against a local `node:http` camera: two snapshot calls within 1 s fetch once;
  after 1 s fetch again; concurrent calls share one fetch; a 500, an HTML answer and a 6 s silence
  reject with `CameraUnreachable`; two viewers share one upstream; the upstream closes 5 s after the
  last `stop()` and stays open while one viewer remains; 15 s without a frame ends the viewers'
  streams; `close()` ends all.
- [ ] Implement, run `pnpm exec vitest run packages/api/src/camera-proxy.test.ts packages/api/src/mjpeg.test.ts`, commit.

### Task 3: Routes

**Files:**
- Create: `packages/api/src/routes/cameras.ts`, test `packages/api/src/routes/cameras.test.ts`
- Modify: `packages/api/src/app.ts` (create the proxy, register routes, close on `onClose`),
  `packages/api/src/errors.ts` (`camera_unreachable`, reuse `camera_not_found` / `printer_not_found`)

**Interfaces:** `cameraRoutes(app, { farm: FarmRuntime; proxy: CameraProxy })`.

- [ ] Tests (sim printer whose webcam list points at a local fake camera): snapshot answers the JPEG
  for a viewer; `401` without login; `403` without `printers.view`; `404` for an unknown camera and a
  disabled one; `502 camera_unreachable` when the camera is down; the stream answers the headers from
  the constraints and a first frame (read over a real socket from `app.listen({ port: 0 })`); a name
  with a space works.
- [ ] Implement, run, commit. Then `pnpm api:generate`, commit the regenerated SDK files.

### Task 4: Web app

**Files:**
- Modify: `packages/web/src/features/printer/Cameras.tsx` (URLs from `cameraAccess`, error text,
  `linksToStream(camera, access)`), `packages/web/src/features/walk/Slide.tsx`
- Modify: settings UI: farm value on the Lights tab, location in `LocationDialog`, model, profile and
  printer in their own settings forms; `packages/web/src/app/ownSettings.ts`
- Test: `packages/web/src/features/printer/Cameras.test.tsx` (or the existing printer page test),
  walk test, settings tests
- Modify: catalogs (`pnpm i18n:extract`, Ukrainian entries)

**Interfaces:** `cameraUrls(printerId, camera, access): { picture: string | null; streamLink: string | null }`.

- [ ] Tests: with `server` the image source is `/api/printers/<id>/cameras/Whisker%20cam/stream` and no
  "Open stream" link; with `direct` it is the printer's URL and the link shows for `other`; a failed
  image says "The server cannot reach this camera." with `server`.
- [ ] Tests: each settings form saves `cameraAccess`.
- [ ] Implement, extract catalogs, run the web tests touched, commit. Render the printer page and a
  walk-through slide against the simulator and check the style guide's Review section.
