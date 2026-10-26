# M2.1 Printer models, profiles and photos Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A printer has a profile, a profile belongs to a printer model, and a printer shows a photo. Models and profiles are entered by hand or imported from Orca Slicer's printer database through a picker like Orca's setup wizard.

**Architecture:** Bed geometry and a catalog source interface live in core. A new package, `@plastic-barrel/catalog-orca`, parses Orca's `resources/profiles` layout and reads it from GitHub (latest release, pinned to its commit) or from a local folder. The database gains models, profiles, content-addressed images and farm secrets; printers get a profile and a photo. The API serves models, profiles, images and the import (preview and apply); the web gets a printer models page, the picker, a profile and photo on the printer settings page, photos on tiles and the printer page, and a GitHub token field in Farm settings.

**Tech Stack:** as M1. No new dependencies: GitHub is reached with `fetch`, pictures are checked by their magic bytes and never re-encoded.

**Spec:** `docs/superpowers/specs/2026-10-25-farm-manager-design.md` (3.2, 3.2a-3.2c, 4.6.8, 4.12, 9.4), ADR 0012. Research: `.local-data/research/orca-printer-database.md` (local).

## Global Constraints

- All earlier constraints apply (Node 24, exact versions, Biome, TS 7 `erasableSyntaxOnly`, tests first, cats in examples, AI disclosure trailer, `describeTable` for every new table and column, `pnpm docs:schema`, `pnpm api:generate`, Lingui en + uk with correct plurals, every route declares `config.permission`, no `Date.now()` or `new Date()` in package sources).
- No Orca data and no real printer names in the repository. Tests use a synthetic vendor tree in Orca's format: vendor "Whiskers Works", models "Whiskers Works Mittens 220", "Whiskers Works Tabby Delta" and a pellet printer "Whiskers Works Hairball FGF".
- Tests never reach the network: the GitHub transport runs against a fake `fetch`.
- The migration is `0010-printer-models`. Other branches also add migrations from 0010; the number is settled when the branches merge.
- Viewing models, profiles and images needs `printers.view`; changing them, uploading photos and importing needs `printers.manage`; the GitHub token needs `settings.manage`.

## Review Focus

1. A preset that inherits its bed from a base, a bed written as one comma string, and a preset chain that never sets the bed (Orca's defaults: 200 x 200, height 100) all give the right bed.
2. GitHub's rate limit stops the import with a clear message and one notification, never a stack of retries; a short `Retry-After` is waited out once; the token never goes to a host other than GitHub's.
3. A profile or model that a printer uses cannot be deleted; the import never deletes.
4. A printer's photo follows its model's picture until a custom photo replaces it, and back after the custom one is removed, live on every screen.
5. An uploaded file that is not a PNG, JPEG or WebP picture is refused whatever its content type says.

---

### Task 1: Bed geometry and the catalog source interface in core

**Files:** `packages/core/src/bed.ts` (+ test), `packages/core/src/catalog.ts`, `packages/core/src/index.ts`.

- `describeBed(polygon)`: shape `rectangle` (four axis-aligned corners), `circle` (eight or more points at one distance from the centre, within 1 %), else `polygon`; width, depth and origin from the bounding box. Refuses fewer than three points.
- `rectangleBed(width, depth)` and `circleBed(diameter)` build polygons for models entered by hand.
- `CatalogSource` (release, vendors, models of a vendor, resolve chosen models and variants into a model and profiles, model picture) with `CatalogRateLimitError` (retry time, whether a token was used), `CatalogTokenError` and `CatalogUnavailableError`.
- [ ] Tests: a rectangle, a delta bed centred on 0,0 with its negative origin, a notched bed, too few points, the builders. Commit `feat(core): describe printer beds and catalog sources`.

### Task 2: Storage for models, profiles, photos and farm secrets

**Files:** `packages/db/src/migrations/0010-printer-models.ts`, `packages/db/src/{database,migrations,index}.ts`, `packages/db/src/{printer-models,images,farm-secrets}.ts` (+ tests), `packages/db/src/printers.ts` (+ test), `docs/schema.md`.

- `images(id = sha256 hex, media_type, bytes, created_at)`; `printer_models(id, vendor, name, technology fff|fgf, variants text[], bed_polygon jsonb, bed_exclude jsonb, max_height, image_id, source, source_key, source_ref jsonb, created_at, updated_at)`, unique `(source, source_key)`; `printer_profiles(id, model_id fk cascade, name, variant, nozzle_diameters float8[], nozzle_type, gcode_flavor, bed_polygon, bed_exclude, max_height (null = the model's), source, source_key, source_ref, created_at)`; `printers.profile_id` (fk restrict) and `printers.image_id`; `farm_secrets(key, value_encrypted, updated_at)`.
- Repositories: models and profiles (list, get, create, update, delete with `in_use` refusal, upsert by source key in one transaction per model), images (put by content, get, prune unreferenced), farm secrets (set, clear, has, get decrypted). `PrinterRecord` gains `profileId` and `photo: { imageId, inherited }`.
- [ ] Tests: describe every column (the schema generator fails otherwise); upsert twice keeps one row; deleting a used profile or its model is refused; a printer's photo is its own, else its model's; prune keeps referenced images. Commit `feat(db): store printer models, profiles and photos`.

### Task 3: The Orca parser

**Files:** `packages/catalog-orca/{package.json,tsconfig.json}`, `packages/catalog-orca/src/{parse,index}.ts` (+ test), `packages/catalog-orca/src/testing.ts` (synthetic tree).

- Vendor index (`machine_model_list`, `machine_list`), model files (`nozzle_diameter` as `"0.4;0.6"`, `machine_tech`), presets resolved through `inherits` within the vendor (cycle and missing parent refuse that preset only), `printable_area` as an array or one comma string, `bed_exclude_area` without `0x0`, defaults when nothing in the chain sets them, numbers from strings.
- The model's bed is the bed of its 0.4 preset, else the first; a profile keeps its own bed only when it differs.
- [ ] Tests on the synthetic tree: inherited bed, comma string, defaults, per-nozzle bed, delta bed, cycle, missing parent, pellet model. Commit `feat(catalog-orca): read Orca printer profiles`.

### Task 4: Reading Orca from GitHub or a folder

**Files:** `packages/catalog-orca/src/{github,folder,source}.ts` (+ tests).

- GitHub transport: latest release → its commit (`application/vnd.github.sha`) → the `resources/profiles` tree with blob SHAs (three tree calls); files from `raw.githubusercontent.com` at the commit. Release lookups are cached for ten minutes, trees and files by commit (files bounded by total size). At most four raw requests and one API request run at a time.
- Rate limits: `403`/`429` with `x-ratelimit-remaining: 0` or `Retry-After`; a wait of up to 10 s is waited out once, longer ones raise `CatalogRateLimitError` with the time GitHub names. A `401` raises `CatalogTokenError`. The token goes only to `api.github.com` and `raw.githubusercontent.com`.
- Folder transport: the same tree from a local `resources/profiles` folder; the release is "local folder".
- `OrcaCatalogSource` implements the core interface over either transport. Vendor names are the index file names; covers are `<model>_cover.png`.
- [ ] Tests with a fake `fetch`: the call sequence, caching (a second read makes no request), the concurrency limit, a short `Retry-After` waited out, a long one and an exhausted limit raising the error with the reset time, the token sent to GitHub and never to a mirror, a `401`; the folder transport on the synthetic tree written to a temp folder. Commit `feat(catalog-orca): fetch the profiles from GitHub or a folder`.

### Task 5: Models, profiles and photos in the API

**Files:** `packages/core/src/{hooks,farm}.ts` (+ test), `packages/api/src/routes/{printer-models,images,printers}.ts` (+ tests), `packages/api/src/{app,main,store,test-app,schemas,errors}.ts`, `tools/openapi/export.ts`, `docs/api/{errors,permissions}.md`, `packages/sdk/*`.

- `PrinterView` gains `profileId` and `photo: { id, inherited } | null`; `FarmRuntime.refreshAll()` (was `refreshPlaces`) republishes what changed after a model or profile change.
- `GET/POST/PATCH/DELETE /api/printer-models` and `/api/printer-profiles`; models answer with the bed described (shape, width, depth, origin) and their source with attribution. `PUT/DELETE /api/printer-models/{id}/image` and `/api/printers/{id}/photo` take a PNG, JPEG or WebP body up to 5 MB, checked by magic bytes. `GET /api/images/{id}` answers the bytes with an immutable cache header. Printer create and update take `profileId`.
- Codes: `model_not_found`, `profile_not_found`, `model_in_use`, `profile_in_use`, `invalid_image`, `image_not_found`.
- [ ] Tests: permissions, the bed description, in-use refusals, a photo upload replacing the inherited picture and its removal bringing it back, a fake PNG refused, the immutable header. Commit `feat: give printers a profile and a photo`.

### Task 6: The import in the API

**Files:** `packages/api/src/catalog.ts` (+ test), `packages/api/src/routes/catalog.ts` (+ test), `packages/api/src/routes/settings.ts`, `packages/core/src/hooks.ts` (`catalog_rate_limited`), `packages/api/src/config.ts` (`PB_ORCA_PROFILES_DIR`), docs, SDK.

- `GET /api/catalog/{source}/vendors`, `GET /api/catalog/{source}/vendors/{vendor}/models` (marks what is imported), `GET /api/catalog/{source}/image?key=` (the picker's covers, from the source's cache), `POST /api/catalog/{source}/import/preview` and `POST /api/catalog/{source}/import`, all `printers.manage`. The preview says per model and profile `create`, `update` (with the fields that change) or `unchanged`; the import stores each model in its own transaction and answers what it stored, what failed and whether a rate limit stopped it.
- A rate limit answers `429` `catalog_rate_limited` with `retryAt` and `tokenUsed`; the farm gets one `catalog_rate_limited` notification per limit window. A refused token answers `502` `catalog_token_rejected`, an unreachable source `502` `catalog_unavailable`.
- `GET/PUT /api/settings/github-token` (`settings.manage`): whether a token is set; set or clear it. The token is never returned.
- [ ] Tests over the synthetic tree with a fake source transport: preview then import, a second preview says unchanged, an update after the tree changes, a rate limit answer and its single notification, the token stored encrypted and used by the next request. Commit `feat(api): import printer models from a catalog source`.

### Task 7: The printer models page

**Files:** `packages/web/src/features/models/*` (+ tests), `packages/web/src/app/{router,Shell}.tsx`, `packages/web/src/pages/PrinterModelsPage.tsx`, catalogs.

- Setup → "Printer models": one card per model (picture, vendor, name, bed size and shape, height, attribution for imported ones) with its profiles; add, edit and delete models (rectangle or round bed entered by size) and profiles; a refused delete says the printers that use it. The button "Update the printer database from Orca Slicer" leads to the picker.
- [ ] Tests: list, add a model and a profile, delete refused while in use, uk plurals of the profile count. Commit `feat(web): manage printer models and profiles`.

### Task 8: The Orca picker

**Files:** `packages/web/src/features/models/OrcaPicker.tsx` (+ test), `packages/web/src/pages/OrcaImportPage.tsx`, router, catalogs.

- Vendor list with counts, a search over vendors and model names, model cards with covers and a checkbox, nozzle chips under a picked model with only 0.4 picked at first, "Show pellet printers" off by default, already imported models marked, the attribution with a link. "Review" shows the preview; "Import" applies it and reports what was stored or failed.
- A rate limit shows what happened, when to try again and a link to Farm settings for a token; a refused token says so.
- [ ] Tests: pick a model and a nozzle, pellet printers hidden, search, preview then import, the rate-limit message. Commit `feat(web): pick printer models to import from Orca Slicer`.

### Task 9: Profile and photo on the printer pages

**Files:** `packages/web/src/features/printer/{PrinterSettings,PrinterDetail}.tsx`, `packages/web/src/features/farm/PrinterTile.tsx`, `packages/web/src/ui/PrinterPhoto.tsx` (+ tests), catalogs.

- Printer settings: a profile select grouped by model; the photo with "Upload a photo" and, for a custom one, "Use the model's picture". Tiles and the printer page header show the photo when there is one.
- [ ] Tests: choosing a profile sends `profileId`; an upload sends the file; a tile shows the photo. Commit `feat(web): show printer photos and choose a printer's profile`.

### Task 10: GitHub token and the rate-limit notification in the web and the bot

**Files:** `packages/web/src/features/settings/{FarmSettingsView,GitHubTokenForm}.tsx` (+ test), `packages/web/src/features/notifications/*`, `packages/ext-telegram/src/messages.ts` (+ test), catalogs.

- Farm settings: a "GitHub token" section saying what it is for, when it is needed and how to create one with no scopes (link to GitHub's documentation); set, replace or remove it; the token is never shown back.
- The notification centre and the bot word `catalog_rate_limited` without a printer.
- [ ] Tests: set and remove the token; the notification line without a printer in en and uk. Commit `feat: explain GitHub's rate limit and take a token`.
