# Fill the Plate Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.
> Steps use checkbox (`- [ ]`) syntax for tracking. The owner asked for native execution, without another question.

**Goal:** Nine pull requests that take a sliced part to filled beds for several printers, starting with tests that the
Python library and its ports share.

**Architecture:** Six pull requests carry the library and go to platenest when its author agrees; three carry the farm's
page, plates and server jobs. Each stands on the ones it names. The farm keeps the library in `packages/nest` and does
not wait for the author.

**Tech Stack:** Python 3.12, pytest, Shapely; Rust, Sparrow, `wasm32-wasip1`; TypeScript, vitest, React.

**Spec:** `docs/superpowers/specs/2026-12-28-fill-the-plate-design.md`. It planned one pull request; the owner chose
stages on the same day, so this plan sets the order instead of section 12.

## Global Constraints

- platenest: branch from `dev`, `ruff check . && ruff format --check .` and `pytest` pass, a line in `CHANGELOG.md`
  under `[Unreleased]`, conventional commits, no model files in the repository, no new runtime dependency.
- Nothing is opened, pushed or published in the author's repository without the owner's explicit yes.
- No real products, people or printers in any text; cat toys as examples.
- Ported files keep AGPL-3.0-or-later and the author, Valeriy V. Pushkar, and say what changed.
- Commits carry `Co-Authored-By: Claude <noreply@anthropic.com>`; pull requests end with the project's AI line.
- Shared cases never compare coordinates, order or bitmaps.

## The pull requests

| Key | Repository | What it brings | Needs |
|---|---|---|---|
| L1 | platenest | shared cases and one checker for every language | |
| L2 | platenest | the Rust module as WebAssembly, run on the cases | L1 |
| L3 | platenest | TypeScript: outlines, rows, the exact check, running the module | L2 |
| L4 | platenest | TypeScript: reading and writing project 3MFs | L3 |
| L5 | platenest | TypeScript: a bitmap packer for round beds, excluded areas and holes | L4 |
| L6 | platenest | Python uses the same module in place of spyrrow | L2 |
| F1 | plastic-barrel | the page, computed in the browser, projects to download | L3, L4 |
| F2 | plastic-barrel | plates on the farm and finding a sent bed | F1 |
| F3 | plastic-barrel | server jobs and the setting for where to compute | F1 |

Every description to the library's author carries this diagram. Only its last line differs: it names the pull request
being read. The boxes hold names, never the keys of the table; numbers go before the names once all of them exist.

```mermaid
flowchart TB
  tests["#35;5 shared tests"]
  wasm["#35;6 WebAssembly module"]
  layout["#35;7 TypeScript layout"]
  project["#35;8 TypeScript 3MF"]
  zones["#35;9 bitmap packer in TypeScript"]
  python["#35;10 Python on the module"]
  tests --> wasm
  wasm --> layout
  layout --> project
  project --> zones
  wasm --> python
  classDef current fill:#d9b064,stroke:#8a6a2c,color:#24190a
  class tests current
```

The author has no use for the farm, so nothing sent to platenest mentions it. The farm's own pull requests carry the
whole picture:

```mermaid
flowchart TB
  tests["platenest #35;5 shared tests"]
  wasm["platenest #35;6 WebAssembly module"]
  layout["platenest #35;7 TypeScript layout"]
  project["platenest #35;8 TypeScript 3MF"]
  zones["platenest #35;9 bitmap packer in TypeScript"]
  python["platenest #35;10 Python on the module"]
  tests --> wasm
  wasm --> layout
  layout --> project
  project --> zones
  wasm --> python
  subgraph plastic-barrel
    page["page in the browser"]
    plates["plates on the farm"]
    server["server jobs"]
    page --> plates
    page --> server
  end
  layout --> page
  project --> page
  classDef current fill:#d9b064,stroke:#8a6a2c,color:#24190a
  class page current
```

Each later stage gets its own steps in this file before its first line of code, because its interfaces come from the
stage before. User documentation goes with F1, F2 and F3.

## Review Focus

- A part placed by an unlisted angle: the checker must refuse it even when nothing overlaps.
- A layout with a part missing and no rejection for it: refused, naming the part.
- A runner that prints nothing, prints no JSON or exits with an error: that case fails with the reason, the rest run.
- A copy placed right at an excluded area: refused when closer than half the spacing.
- A count of `NaN` or a plate number past the plate count: refused, not a crash in the checker.

## L1: shared cases

All paths are in platenest.

| File | Responsibility |
|---|---|
| `cases/README.md` | the format of a case and of an answer, the rules, how to run another implementation |
| `cases/*.json` | the cases, one file per subject: `pack`, `fill`, `centre`, `zone`, `refused` |
| `cases/shapes.py` | moved from `tests/`, unchanged; `pythonpath` gains `cases` |
| `cases/check.py` | loads cases, builds requests, checks an answer, runs a command over all cases |
| `tests/test_cases.py` | runs the cases against `platenest.pack` |
| `tests/test_check.py` | feeds the checker bad answers |

### Task 1: the checker

**Interfaces, produced:**

- `load() -> list[dict]`: every case, each with `id` as `"<file>: <name>"`.
- `request(case) -> dict`: what an implementation gets: `parts` with `vertices`, `triangles`, `quantity`, `fill`; `zone`
  with `width`, `depth`, `allowed`, `excluded`, `max_height`; `options` with `spacing`, `rotations`, `centre`,
  `resolution`, `fill_limit`. Every field is present, defaults filled in.
- `problems(case, answer) -> list[str]`: empty when the answer holds.
- An answer is `{"plate_count", "placements": [{"part", "plate", "x", "y", "angle"}], "rejected": [{"part", "reason"}],
  "fill_limited": [part]}`, or `{"error": "<text>"}` for a request it refuses. The names are those of `PackResult`.

A case file is a list of
`{"name", "parts": [{"shape": {"box": [40, 40, 6]}, "quantity", "fill"}], "zone", "options", "expect"}`. A shape is one
of `box`, `frame`, `u_shape`, `ring`, `sliver` with the arguments of `shapes.py`, or `mesh` with `vertices` and
`triangles`. `expect` holds `placed` (copies per part; at least that many for a `fill` part), `plates` (at most),
`rejected` (`[[part, reason]]`, exact), `fill_limited`, `centre` (`[x, y, within]`), or only `refused: true`.

Always checked: known part and plate numbers, finite positions, listed angles, gaps of at least the spacing less 0.01 mm,
overlap under 0.01 mm², at least half the spacing less 0.01 mm to the plate's edge and to what is not allowed, fill
plates after the counted ones and never mixed.

- [x] Move `tests/shapes.py` to `cases/shapes.py`, add `cases` to `pythonpath`; `pytest -q` passes as before.
- [x] Write `tests/test_check.py`: a good answer of two boxes gives `[]`; then one test per line, each expecting a
  message that names the fault: gap 1.5 for spacing 2, overlap, outside the plate, inside an excluded area, 0.5 mm from
  an excluded area, angle 45 of `[0, 90]`, a missing copy, an unexpected rejection, a plate number past the count, `x`
  of `NaN`, two fill parts on one plate, an answer without `placements`.
- [x] Run it: fails, no module `check`.
- [x] Write `cases/check.py` until it passes. Commit `test: a checker for cases shared with other implementations`.

### Task 2: the cases

- [x] Write `tests/test_cases.py`: one parametrised test over `load()`, calling `pack` and asserting
  `problems(case, answer) == []`; a `ValueError` becomes `{"error": …}`.
- [x] Write the cases from the existing tests: nine from `test_pack.py`, six from `test_fill.py`, four from
  `test_centre.py`, the off-grid ones of `test_deferred_minors.py`, the oversized fill part of `test_review_fixes.py`,
  what JSON can say of `test_types.py`, and the 52-part set of `test_acceptance.py`.
- [x] Break each kind of rule once in `pack` by hand (spacing, zone, rotation) and see the cases fail.
- [x] Delete a Python test only when a case checks all it checked. Tests of pixels, speed, determinism, callbacks and
  numpy input stay. Commit `test: move tests of results into shared cases`.

### Task 3: running another implementation

- [x] Test in `tests/test_check.py`: `main(["python", "<runner>"])` over a runner that wraps `pack` returns 0; one that
  prints nothing, one that prints `hello` and one that exits with 3 each return 1 and name the case.
- [x] `main(command: list[str]) -> int`: for each case the command starts once, reads the request on stdin and writes the
  answer on stdout, 60 seconds at most.
- [x] Write `cases/README.md` with the format, one full example and the command; a line in `CHANGELOG.md` and in
  `CONTRIBUTING.md`. Commit `docs: how another implementation runs the shared cases`.
- [x] Run `ruff check . && ruff format --check . && pytest -q`.

## L2: the Rust module

All paths are in platenest; the branch stands on L1. TypeScript and Python both search by asking for one copy more, so
the module does one attempt and the loop stays with the caller. That differs from section 4.3 of the spec, where the
module wrote a line per better count: a single attempt also serves `optimize`, and a caller can stop between attempts.

| File | Responsibility |
|---|---|
| `rust/src/main.rs` | one request in, one answer out, around Sparrow |
| `rust/Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml` | Sparrow at `07f8bf5`, jagua-rs 2.0.0, Rust 1.101.0 |
| `rust/build.sh` | builds `rust/sparrow.wasm`; `--check` builds and compares |
| `rust/sparrow.wasm` | the built module, committed: nobody needs Rust to use it |
| `rust/LICENSES.txt`, `rust/licenses.py` | licence texts of every crate in the module, and what collects them |
| `rust/README.md` | the contract, limits, building |
| `tests/test_module.py` | the module through `wasmtime` (a new entry of the `dev` extra only) |
| `.github/workflows/ci.yml` | a job that runs `rust/build.sh --check` |

**Interface.** A WASI preview 1 command. Standard input holds one JSON object, standard output gets one JSON line:

- request: `{"items": [{"outline": [[x, y], …], "count"}], "height", "width": number | null, "spacing",
  "rotations": [degrees] | null, "seconds", "seed"}`. `height` is the bed's Y. With a `width` the attempt ends at the
  first layout no wider than it; with `null` it looks for the narrowest until the time is up. `null` rotations mean any
  angle. Spacing is kept whole between parts and by half to the edges.
- answer: `{"width": number, "placements": [{"item", "x", "y", "angle"}]}` by the placement contract,
  `{"width": null, "placements": []}` when the parts did not fit in time, or `{"error": "<text>"}` for a request that
  makes no sense or an outline Sparrow refuses.

### Task 4: the module

- [x] `tests/test_module.py`, with `lay(**request) -> dict` over `wasmtime`: four boxes 40 fit a bed of 100; five do not
  (`width` null); a box 10x90 on a bed 100x50 is turned by 90 or 270; with `width` null three boxes 20x10 end within
  1 mm of the narrowest strip; the same seed gives the same answer; two different items each keep their count; `null`
  rotations lay a 130x10 bar on a 100x100 bed; angles are exactly those requested.
- [x] Refusals, each `{"error"}`: no items, count 0, two points, spacing −1, height 0, seconds 0, empty rotations, input
  that is not JSON, an outline that crosses itself.
- [x] Every shared case the module alone can answer (one plate, no zones, holes, limits or rejections) passes
  `problems`; the test turns meshes into outlines and centres the group.
- [x] Run: fails, no `rust/sparrow.wasm`. Write the crate and `build.sh`; run until it passes. Commit
  `feat: a WebAssembly module that lays outlines with Sparrow`.

### Task 5: building and licences

- [x] `rust/build.sh --check` passes twice from different folders, so the bytes do not depend on where it is built.
- [x] `rust/LICENSES.txt` from `cargo metadata`, only crates compiled for `wasm32-wasip1`. README, changelog, CI job.
  Commit `chore: build the module the same way everywhere`.

## L3: TypeScript layout

All paths are in platenest, in `typescript/`; the branch stands on L2. The package runs on Node 24 and in browsers, is
written in the TypeScript that Node strips by itself, and depends on `clipper2-ts` (BSL-1.0, no dependencies of its
own). Tests use `node:test`.

| File | Responsibility |
|---|---|
| `src/types.ts` | `Mesh`, `Outline`, `Bed`, `Item`, `Placement`, `Layout`, `Options` |
| `src/outline.ts` | `outlineOf(mesh): Outline`, `heightOf(mesh): number`, `place(outline, placement): Outline`, `bounds` |
| `src/check.ts` | `faults(items, bed, spacing, placements): string[]` on the exact outlines |
| `src/rows.ts` | `rows(items, bed, options): Placement[] \| null`, straight rows |
| `src/module.ts` | `attempt(module: WebAssembly.Module, request, clock): Answer`, the WASI calls the module makes |
| `src/fill.ts` | `refusal(...)` and `search(...)`, the loop over the ways |
| `cases/run-case.ts` | the shared cases on this package |

**Interfaces.**

- `Outline = {outer: Point[], holes: Point[][]}[]`, `Point = [x, y]`, millimetres.
- An `Item` is `{outline, count}`: `count` copies in one set. A layout holds whole sets.
- `refusal(outline, height, bed, options): 'empty_mesh' | 'too_tall' | 'too_large' | null`.
- `search(module | null, items, bed, options, clock): Generator<Layout | null>` yields a better layout, or `null` after
  an attempt that found none, so the caller can stop between any two. `options.sets` is `{from, to}`; equal ends ask for
  one count. It ends at `to`, after `options.idleSeconds` (30) without a better layout or after `options.seconds` (120).
- `clock(): number` gives milliseconds. The package never reads the time by itself.

### Task 6: outlines and the check

- [x] Shared checker: an answer `{"unsupported": "<what>"}` is counted apart and never as held, so a port can grow. This
  goes into L1.
- [x] Tests: a box, a frame with one hole, a ring closed although its ends miss by 1e-15, an L from two overlapping
  boxes, a mesh with triangles of both directions, only vertical triangles (empty), two separate towers (two pieces), a
  200 000 triangle mesh in under 2 seconds. Areas within 0.01 mm² of the known ones.
- [x] `outlineOf`: snap to 0.0001 mm, turn every projected triangle counter-clockwise, cancel edges that run both ways,
  walk what is left into loops and unite them with the non-zero rule. Shared edges cancel, so a large mesh costs only
  its silhouette.
- [x] Tests of `faults`: gap 1.5 of 2, overlap, one part inside another, a part in the hole of a frame is fine, outside
  the bed, 0.5 mm from the edge, touching parts with spacing 0 are fine.

### Task 7: rows, the module and the search

- [x] Tests of `rows`: 9 boxes 30x12 on 100, turned when that fits more, four boxes 50 without spacing on exactly 100,
  a set of two sizes, `null` when it does not fit.
- [x] Tests of `attempt`: the example of `rust/README.md`, an error answer, a trap becomes an `Error`.
- [x] Tests of `search`: a fixed count uses rows when they are enough; an L bracket gets more than rows give; it ends by
  idle time and by total time on a false clock; every layout passes `faults`; a set of two parts; the group is centred;
  without a module only rows are tried.
- [x] `run-case.ts` through `python cases/check.py`: no case fails; excluded and allowed areas, parts in holes and
  several counted plates are `unsupported` until L5.
- [x] CI job for Node 24, README, changelog. Commit `feat: a TypeScript library that fills a bed`.

## L6: Python on the module

All paths are in platenest; the branch stands on L2. `optimize` keeps its signature and its rules.

| File | Responsibility |
|---|---|
| `src/platenest/sparrow.py` | `strip(items, height, width, spacing, rotations, seconds, seed)`, the module through `wasmtime` |
| `src/platenest/optimization.py` | calls it where it called spyrrow |
| `pyproject.toml` | extra `optimize` is `shapely`, `wasmtime`; the wheel gets `rust/sparrow.wasm` as `platenest/sparrow.wasm` |

- [x] Tests: the ring of `shapes.py` filled for a few seconds ends with a layout (it crashes with spyrrow); a filling
  attempt ends at the first fit; a refused outline keeps the layout and reports a diagnostic; `platenest` imports
  without `wasmtime`; the built wheel holds the module.
- [x] Replace spyrrow. The module keeps half the spacing to the edges itself, so it gets the bed and not the shrunken
  area; filling passes the bed's width and ends early.
- [x] Compare counts before and after on the same shapes and time. If the module finds fewer, say so in the pull request.
- [x] README, changelog, licences in the wheel. Commit `feat: optimize with the WebAssembly module`.

Measured for 45 s each on 230 x 230 mm: L bracket 21 with spyrrow and 23 with the module, crescent 20 and 21, counted
parts equal.

## L4: TypeScript projects

Files: `typescript/src/project.ts` (reading, writing, bed, obstacles, brim), `typescript/src/xml.ts`,
`typescript/test/project.test.ts`, `typescript/test/project-file.ts`. New dependency `fflate`.

- [x] Tests: parts, copies and tilt of a plate; placements against the contract; what is kept and what is left out;
  pauses and height ranges; settings of another project; damaged and too large files.
- [x] `openProject`, `bedOf`, `obstacle`, `brimOf`, `writeProject`.
- [x] A real slicer: OrcaSlicer 2.5.4 slices a project with a modifier, a height range and a pause, and the filament of
  a copy equals the original's.

OrcaSlicer gives the settings of an object to its first copy only when the model does not name the program that wrote
it. The writer copies that line from the source, and a test holds it.

## L5: a bitmap packer in TypeScript

Files: `typescript/src/bitmap.ts`, `typescript/src/bed.ts`, and `allowed` and `excluded` on `Bed`.

- [x] Tests: the bitmap, round beds, an excluded corner, parts in holes, separate feet, several beds, the exact check.
- [x] The bitmap packer. `search` runs rows, bitmap, Sparrow; `spread` lays a set on several beds.
- [x] All 33 shared cases hold.

## F1: the page, computed in the browser

One pull request in this repository. The farm changes nothing yet, so "What to do" and "Compute" of the mockups come
with F2 and F3; the one button is **Download the project**.

### Task 9: the library in `packages/nest`

Files: `packages/nest/{src,test,rust}` copied from platenest pull requests 6 to 9, `LICENSE.md`, `README.md` that names
the source commit; `src/grow.ts` is new.

- [x] The library's tests run under vitest unchanged but for the test runner, 73 of them.
- [x] `grow(outline: Outline, by: number): Outline` for a brim of a fixed width. Tests: a 10 mm square grown by 5
  spans 20 mm; a hole narrower than the brim closes; `by` 0 gives the same outline.
- [x] `pnpm nest:wasm [--check]` builds the module in the `rust` container of the pinned version.

### Task 10: what the server adds

- [x] `project: { plate: number | null, checked: boolean } | null` on every version of `GET /api/plates`. Tests: null
  without one, the plate and `checked` with one.
- [x] `'wasm-unsafe-eval'` in the app's `script-src`, not in the API's or the docs'.

### Task 11: computing, in `packages/web/src/features/fill`

- `plan.ts`: `baseName(plate)` (drops a count such as "x4" at its end), `bedName(base, count)`, `fileName(base,
  profile)` without characters a file cannot have, `groupsOf(parts, how, counts)`, `versionsWithProject(plates,
  profileId)` newest first, `bedFor(settings, profileBed)`: the smaller of the two rectangles with its offset.
- `layouts.ts`: `layouts(module, items, bed, wanted, options, clock)`, a generator over `search` that yields
  `{ sets, placements, largest }` for each wanted count as soon as it is known to fit, and every better largest.
- `project.worker.ts` and `search.worker.ts`: thin; `workers.ts` starts them and is what the page's tests replace.

- [x] Tests of `plan.ts` and `layouts.ts` first. A wanted count that no method finds alone is taken out of a larger
  layout, so a count up to the largest always has a bed.
- [x] A search ends at the largest wanted count when "As many as fit" is off.

### Task 12: the page

- [x] `/plates/$plateId/fill`, `FillPage.tsx`, and **Fill the bed** on the plate page, off with the reason without a
  checked project with a matched plate.
- [x] Tests with fake workers: one part, sets, each on its own, a printer without a project, too large, Enough and
  Search more, a count left out, the download.
- [x] Leaving asks while a search runs or a layout was not downloaded.
- [x] Render at 1728, 1440, 390 and 375 in both languages and run the review of the style guide.
- [x] A real run in Chromium on the built app, and OrcaSlicer slices what it downloads.
- [x] `docs/user/{en,uk}/daily-work/fill-the-bed.md` with screenshots.

## F2: plates on the farm

The farm names the beds, since only it knows which names are taken. So the page asks for the plates first, writes the
projects under the names it gets back and downloads them. A failure leaves the plates; asking again finds them.

A request names sets and counts instead of loose beds. Every bed of a project then holds the same set, which is what
the numbering rule compares.

### Task 13: rules of a filled bed (`packages/core/src/printing/fill-beds.ts`)

**Produces:**

- `fillBedName(name: string, count: number): string`, `fillFileName(words: readonly string[]): string`; the page's
  `bedName` and `fileName` use them.
- `FillObject { name: string; count: number; partId?: string | null }`: an object of one set. `partId` null is "not a
  part", left out is unknown.
- `fillParts(objects: { name; count }[], source: { copies: { name; copies }[]; objects: ConfirmedObject[]; yields }):
  FillObject[]`: the parts of the source version by object name; a name confirmed as two parts stays unknown.
- `sameSet(a: FillObject[], b: FillObject[]): boolean`
- `matchFillBed(sent: { projectName; plateKey; objects: string[] }, beds: FillBed[]): FillBed | null`
- `fillBedObjects(objects: string[], bed: FillBed): ConfirmedObject[] | null`: null when a part is unknown.

- [x] Tests: OrcaSlicer's job name, characters it drops, "(1)" in the name, one copy too many, another bed name, a
  name with brackets as G-code spells it, a purge tower, a file without objects, two projects of which one name begins
  the other.

### Task 14: the table and the repository

`packages/db/src/migrations/0181-fill-beds.ts`, `packages/db/src/fill-beds.ts`.

**Produces:** `FillBedRepository.fill(input): Promise<FilledProject[]>`, `.waiting(printerProfileId)`,
`.markSent(id, at)`; `PlateWithVersions.waitsForFile: boolean`.

- [x] Tests: a plate per bed; ×N of the source goes to the source; filling again makes nothing; an archived plate gets
  a new one; another set takes the next number for the whole project; a plate made by hand with the same parts is taken,
  one with other parts moves the number on; an unknown profile makes nothing at all.

### Task 15: `POST /api/plates/fill`

`packages/api/src/routes/plate-fill.ts`. Needs `catalog.manage` and `files.confirm`.

- [x] Tests: the answer, a version without a project, an object the plate has not, a missing right, `waitsForFile` in
  `GET /api/plates`.

### Task 16: a sent bed finds its plate

`UploadService.receive` and `POST /slicer/{segment}/farm/plate-links/lookup`.

- [x] Tests: the lookup proposes the plate; a send becomes version 1 with the parts and colours of the source with
  automatic versions off; the link is made under the sent name; the person's pick wins; a link wins; a filament that
  does not match waits with the plate proposed; a plain send waits.

### Task 17: the page and the plate

- [x] **What to do** with two cards, only the second without the rights; making plates, then the download; the plates
  in the result; a failure that leaves the download.
- [x] The plate page and the list say that a plate waits for its file.
- [x] Render at 1728, 1440, 390 and 375 in both languages.

### Task 18: the whole way

- [x] A bed filled on the page, sliced by OrcaSlicer and sent by the plugin becomes version 1 of its plate.
- [x] `docs/user` in both languages with screenshots, `docs/architecture.md`, `docs/schema.md`, the SDK.

## F3: server jobs

The server runs the same search as the page. What both share moves out of the web app into a package of its own; the
server adds a queue, a child process and a table. The page keeps one state for its searches and gets it from either.

Decided here, within sections 3 and 7 of the spec:

- A person has one job for a plate, and asking again changes it: beds found for the same printer, file, parts and
  spacing stay. So a tick on the page does not start the search over. A job for another plate ends the unfinished one.
- The job starts by itself, as the search in the browser does, a second after the last change on the page.
- The page reads the source project itself in both ways, since it draws the parts and refuses a damaged file before
  anything starts. The server reads the projects that give settings and writes the results.
- `GET /api/fills?plateId=` also says what `fillComputeAt` is, so that the page needs no right to read settings.
- Without `files.upload` the page computes in the browser, whatever the setting says.
- A project is asked for with its name and counts, since only `POST /api/plates/fill` knows the final name and the
  search may find more meanwhile.

```mermaid
flowchart TB
  page["page"] -->|"POST, GET every second"| routes["/api/fills"]
  routes --> jobs["FillJobs: queue, state"]
  jobs --> table["fill_jobs"]
  jobs -->|"messages"| child["child process, nice 19"]
  child --> thread["a thread per search"]
```

### Task 19: `packages/fill`, shared by the page and the server

Moved from `packages/web/src/features/fill` with their tests: `layouts.ts`, `projects.ts`, `searches.ts`, and
`found.ts` with `Found`, `missing`, `bedsOf`, `leftOut` and `MOST` out of `plan.ts`. It depends on `packages/nest`.

- `FarmBed`: the bed as the farm knows it, by shape, so the package needs no API types.
- `Searches<For>`: `for` is what `start` gets back, geometry in the browser and references on the server.
- `restore(key, saved: Saved)` and `saved(key): Saved` keep a search between two processes; one that was searching waits.

- [ ] Tests: a restored search goes on from its beds with other seeds, one that was searching waits, a finished one
  stays finished. The page's tests stay as they are.

### Task 20: the setting and the table

`fillComputeAt: 'choose' | 'browser' | 'server'` in `packages/core/src/settings.ts`, farm level, default `choose`.
`packages/db/src/migrations/0182-fill-jobs.ts`, `packages/db/src/fill-jobs.ts`.

`fill_jobs`: `id`, `user_id`, `plate_id` (unique together), `source_version_id`, `request`, `results`, `state`
(`waiting`, `running`, `ended`, `interrupted`, `failed`), `problem`, `queued_at`, `ended_at`.

**Produces:** `FillJobRepository`: `.latest(userId, plateId)`, `.get(id)`, `.put(job)`, `.next()`, `.save(id, change)`,
`.ahead(job)`, `.interruptRunning(at)`, `.removeEnded(before)`.

- [ ] Tests: one job for a person and plate; the queue in the order of asking; running ones become interrupted; a week
  old one goes; the job leaves with its plate, version and person.

### Task 21: computing on the server

`packages/api/src/fill/`: `fill-child.ts` (the child: opens projects, runs a thread per search, writes projects),
`search-thread.ts`, `child-process.ts` (starts it and speaks with it), `fill-jobs.ts` (the queue).

- One search child at a time and one more for a download. `nice -n 19`, `--max-old-space-size`, `oom_score_adj` 1000
  so that the kernel takes the child before the server, no secrets in its environment.
- The server looks at the child's memory every second and ends it over the limit; it ends one that is silent for five
  minutes too.
- Projects are copied to a folder of the job under the storage's temporary folder, which is emptied at the start.
- Found beds are saved at most once a second. A stop of the server ends the child and leaves the job interrupted.

- [ ] Tests with a fake child: two people take turns; a change keeps what was found; Enough and Search more; another
  plate ends the first job; a child that dies fails the job and keeps its beds, and Search more starts it again; a stop
  leaves it interrupted; a version without its project fails for its printer only.
- [ ] Tests with the real child: a bracket is laid out, the module runs, memory over the limit ends it, a project is
  written and opens again, the priority is 19.

### Task 22: the routes

`packages/api/src/routes/fills.ts`, by section 7 of the spec, all with `files.upload`.

- [ ] Tests: a job from start to the project; another person gets 404; 403 `fill_in_browser_only`; an unknown version,
  profile or part; a count without a bed.

### Task 23: the page

- `useServerSearches`: the job as the same views the browser's searches give.
- **Compute: In the browser | On the server** beside **Add a printer**; the device remembers it.
- Where the job stands: "2 before yours", interrupted with **Go on**, failed with the reason.
- Leaving asks nothing when the server computes.
- Farm settings, Files, **Filling beds**.

- [ ] Tests: the choice and the two fixed settings; an open job comes back with its counts and printers; a tick changes
  the job once; the download asks for the names the farm gave; interrupted; the queue.
- [ ] Render at 1728, 1440, 390 and 375 in both languages.

### Task 24: the whole way

- [ ] In the built image: a job runs, the module is there, the server answers meanwhile, a restart leaves the job
  interrupted and it goes on.
- [ ] `docs/user` in both languages with screenshots, `docs/architecture.md`, `docs/schema.md`, the SDK.
