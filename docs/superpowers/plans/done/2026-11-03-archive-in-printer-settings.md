# Archiving a printer from its settings only: design and plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** "Archive printer…" appears in one place, the "Archive" section at the bottom of the printer's
settings page, and leaves the header of the printer page. A person who may archive but not change
printers reaches that section through the settings link. The section says where deleting happens.

**Architecture:** Web only, in `packages/web/src/features/printer/`. `PrinterDetail` drops its archive
button and dialog and shows the settings link to whoever may archive. `PrinterSettings` lets in a person
with `printers.archive` and no `printers.manage` and shows them only the "Archive" section. No API
change: deleting still works only for an archived printer. Design and plan share this file because the
task is small (contributor agent workflow design, "What can become an issue").

**Tech Stack:** React 19, React Aria Components, TanStack Router and Query, Lingui, vitest with Testing
Library.

**Spec:** this file and `docs/superpowers/specs/2026-10-31-printer-archive-design.md`, section "The
interface".

**Checked against main at:** `6ca171f`

## Global Constraints

- Write the failing test first, then the code.
- UI work follows ADR 0010 and `AGENTS.md`: if you have the `better-design` MCP, run its review rules on
  the changed screens. Without it, check the screens by hand against "Design". Attach screenshots to the
  pull request either way (Task 2).
- Every visible text goes through Lingui. Run `pnpm i18n:extract`, then give the one new message its
  Ukrainian text from "Design" in `packages/web/src/i18n/locales/uk/messages.po`. The Ukrainian UI uses
  the formal «ви». Change no other message.
- No API, database or permission change. `pnpm api:generate --check` passes without regenerating.
- Examples use cats and cat toys. No Russian. Every commit ends with the `Co-Authored-By` trailer
  (`AGENTS.md`).

## Scope

- `packages/web/src/features/printer/PrinterDetail.tsx`
- `packages/web/src/features/printer/PrinterSettings.tsx`
- `packages/web/src/features/printer/PrinterPage.test.tsx`
- `packages/web/src/features/printer/PrinterSettings.test.tsx`
- `packages/web/src/i18n/locales/*/messages.po` (through `pnpm i18n:extract`, plus the one `msgstr`)
- `docs/superpowers/plans/done/2026-11-03-archive-in-printer-settings.md` (the "Rulings" section only)

## What happens today

- The printer settings page (`PrinterSettings.tsx`) ends with the "Archive" section (`ArchivePrinter`):
  a line of text and "Archive printer…", which opens `ArchiveDialog`. It shows with `printers.archive`.
  The page as a whole needs `printers.manage`; without it, it says "Changing a printer needs the
  printers.manage permission." and nothing else.
- The printer page (`PrinterDetail.tsx`, the `actions` of `PageHeader`) shows the mode switch, the
  "Printer settings" link (with `printers.manage`) and a second "Archive printer…" (with
  `printers.archive`), with its own `ArchiveDialog`.
- The second button was added on purpose: the final review of the archive work found that a role with
  `printers.archive` and without `printers.manage` had no way to archive from the web app, since the
  settings page was closed to it. The test
  `it('offers archiving to a person with printers.archive but not printers.manage, and archives')` in
  `PrinterPage.test.tsx` pins that.
- Deleting works only for an archived printer (`DELETE /api/printers/:id` answers `409 not_archived`
  otherwise) and lives on the archived printer's page (`ArchivedPrinterPage.tsx`,
  `DeleteArchivedDialog.tsx`). It needs `printers.delete`.

## Design

### The printer page

- Remove "Archive printer…", its `ArchiveDialog`, the `archiving` state and the imports that become
  unused from `PrinterDetail.tsx`.
- The "Printer settings" link shows when the person has `printers.manage` or `printers.archive`
  (ruling R2). It keeps its text, icon, target and `search={{ from: 'printer' }}`.

### The settings page

- With `printers.manage`: as today. The "Archive" section stays at the bottom and shows with
  `printers.archive`.
- With `printers.archive` and without `printers.manage`: the page loads the printers list
  (`printersQuery`, enabled for `printers.view`) and shows the back link, the page header
  ("{name} settings"), the existing line "Changing a printer needs the printers.manage permission.",
  and the "Archive" section. Nothing else: no details form, no own settings, no photo, cameras or
  connection facts, and no request for the connection, the models or the profiles **[default]**.
- With neither: as today.
- The rest of the existing branches (no `printers.view`, a printer that does not exist, loading) work the
  same for the archive-only person.

### The "Archive" section

- It stays an ordinary section with an ordinary button, as the archive design says; no red "danger
  zone". Its title, text and button do not change.
- With `printers.delete`, a second paragraph under the first, in the same `m-0 max-w-prose text-muted`
  style:

  | | Text |
  |---|---|
  | en | To delete a printer for good, archive it first. Its page in the archive has the delete button. |
  | uk | Щоб видалити принтер назовсім, спершу заархівуйте його. Кнопка видалення є на його сторінці в архіві. |

- No delete button for an active printer anywhere (ruling R1). After archiving, the dialog goes where
  it goes today (the farm, or the farm edit mode when the settings were opened from there)
  **[default]**.

## Tasks

### Task 1: One archive button, reachable with `printers.archive` alone

**Delegate:** sonnet — a few branches in two components, but the permission matrix has to be tested in
full.

**Files:**
- Modify: `packages/web/src/features/printer/PrinterDetail.tsx`,
  `packages/web/src/features/printer/PrinterSettings.tsx`
- Test: `packages/web/src/features/printer/PrinterPage.test.tsx`,
  `packages/web/src/features/printer/PrinterSettings.test.tsx`

- [ ] **Step 1:** In `PrinterPage.test.tsx`:
  - Replace `it('offers archiving to a person with printers.archive but not printers.manage, and archives')`
    with `it('leads a person who may only archive to the printer settings')`: the same `archivist`
    (`printers.archive`, `printers.operate`, `printers.view`) sees the "Printer settings" link, its
    `href` is `/printers/<id>/settings?from=printer`, and there is no "Archive printer…" button.
  - Replace `it('offers no archiving without printers.archive')` with
    `it('has no archive button in the header')`: a manager with `printers.archive` sees "Printer
    settings" and no "Archive printer…" button.
  - Keep `it('offers the printer settings only to a manager')` as it is: an operator without either
    permission sees no link.
- [ ] **Step 2:** In `PrinterSettings.test.tsx` add:
  - `it('shows a person who may only archive the Archive section and nothing else')`: permissions
    `printers.archive` and `printers.view`. Expect the heading "Luna settings", the text "Changing a
    printer needs the printers.manage permission.", the "Archive printer…" button, no "Save" button, no
    "Cameras" section, and no request whose path ends with `/connection`, nor any to the models or
    profiles.
  - `it('archives from the settings with printers.archive alone')`: the same person presses "Archive
    printer…" and "Archive printer" in the dialog; expect `POST /api/printers/<id>/archive` and the
    location `/`.
  - `it('says where deleting happens to a person who may delete')`: the manager with `printers.delete`
    added sees "To delete a printer for good, archive it first. Its page in the archive has the delete
    button."; without `printers.delete` the text is absent.
  - Keep `it('is closed to whoever cannot manage printers, without asking for the connection')`; its
    `me()` has neither permission.
- [ ] **Step 3:** Run
  `pnpm exec vitest run packages/web/src/features/printer/PrinterPage.test.tsx packages/web/src/features/printer/PrinterSettings.test.tsx`.
  Expected: the new and replaced tests fail.
- [ ] **Step 4:** Implement "Design".
- [ ] **Step 5:** Run the same command. Expected: every test passes.
- [ ] **Step 6:** Run `pnpm i18n:extract`, add the Ukrainian text of the new message, then
  `pnpm i18n:check`, `pnpm --filter @plastic-barrel/web typecheck` and `pnpm lint`. Expected: no
  errors.
- [ ] **Step 7:** Commit: `feat(web): archive a printer from its settings only`.

### Task 2: Look at it

**Delegate:** haiku — running the app and taking screenshots.

- [ ] **Step 1:** Run `pnpm db:up`, `pnpm dev:sim`, `pnpm dev:server` and `pnpm dev:web`. Add a
  simulated printer "Mittens" (see `CONTRIBUTING.md`). Create a role with `printers.view` and
  `printers.archive` only and a user with it.
- [ ] **Step 2:** Take screenshots at 1440 × 900 and 390 × 844, in English and Ukrainian: the printer
  page header as an admin and as that user; the settings page as an admin (bottom, with the new
  paragraph) and as that user. Check that the header has no archive button and that the archive-only
  page shows nothing but the "Archive" section under its header.
- [ ] **Step 3:** With the `better-design` MCP, run its review rules on the two settings screens and fix
  every critical and serious finding. Without it, say in the pull request what you checked by hand.
- [ ] **Step 4:** Run `pnpm check`. Expected: it passes.
- [ ] **Step 5:** Attach the screenshots to the pull request; do not commit them.

## Review Focus

- No permission is widened: the archive-only person still cannot change anything on the settings page,
  and the page sends them no connection, model or profile request.
- Nothing archives or deletes without the dialogs that exist today.
- The archived printer's page and its delete dialog are untouched.

## Rulings

- **R1.** Deleting stays possible only for an archived printer, from its page in the archive. The
  settings of an active printer get no delete button, only the line that says where deleting happens.
  Owner, 2026-11-03, while planning this task.
- **R2.** A person with `printers.archive` and without `printers.manage` gets the settings link and sees
  only the "Archive" section there, rather than a second archive button in the printer page header.
  Owner, 2026-11-03, while planning this task.
- **R3.** The section stays "Archive" with an ordinary button, not a red danger zone, and the line about
  deleting shows only to a person with `printers.delete`. **[default]**

The owner confirmed every **[default]** in this file on 2026-11-03.

The pull request adds its own rulings here, each with a link to the owner's comment when it records a
decision.
