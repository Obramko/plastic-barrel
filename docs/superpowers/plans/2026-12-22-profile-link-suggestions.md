# Links for a new filament profile Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Propose the links of the closest earlier filament profile, and let a person take them in one press where the start waits and on the Filaments page.

**Architecture:** Core holds the pure rule for the closest profile. The colour repository runs it over the stored profiles. One API helper drops filaments Spoolman no longer lists and feeds both the new route and the details of a waiting start. The confirmation takes explicit links.

**Tech Stack:** TypeScript, Kysely (db), Fastify and TypeBox (api), React, React Aria and Lingui (web), vitest.

**Spec:** `docs/superpowers/specs/2026-12-22-profile-link-suggestions-design.md`

## Global Constraints

- Likeness at least 0.6; ties go to the newest profile; same printer profile and material only.
- Nothing is linked without a person's press, and only what the dialog showed.
- Linking needs `filaments.map`.
- Tests one worker under `nice -n 19`, only the touched ones. No migration.

## Review Focus

- The loaded spool is not in the proposal: no links offered, a warning shown. Task 4.
- Two slots with the same new profile: one link entry, not two. Task 3.
- A manual spool (no filament id): the choice is not offered, no warning about the loaded filament. Task 4.
- Spoolman is down: ids stay in the proposal, shown as "Filament 7". Tasks 2 and 4.
- A decision log entry from before this change still loads. Task 3.

---

### Task 1: The closest profile (core)

**Files:** Create `packages/core/src/production/profile-links.ts` and `.test.ts`; export from `packages/core/src/index.ts`.

**Interfaces:** Produces
`interface LinkCandidate { id: string; name: string; printerProfileId: string; material: string; filamentIds: string[]; createdAt: Date }`,
`interface LinkSuggestion { from: { id: string; name: string }; filamentIds: string[] }`,
`nameLikeness(a: string, b: string, material: string): number`,
`suggestLinks(profile: Omit<LinkCandidate, 'filamentIds'>, candidates: readonly LinkCandidate[]): LinkSuggestion | null`.

- [x] Tests: the four rows of the spec's table; "Tabby PETG 0.6 1 липня 2026" against "Tabby PETG 0.6 9 червня 2026" is 1; another material, another printer profile, no links and the profile itself are passed over; the newest wins a tie; two names of material and date only are alike.
- [x] Implement, run, commit.

### Task 2: Repository and route

**Files:** `packages/db/src/colours.ts` (+ test), `packages/api/src/link-suggestions.ts`, `packages/api/src/routes/colours.ts` (+ test).

**Interfaces:** Produces `ColourRepository.linkSuggestions(): Promise<Map<string, LinkSuggestion>>` and
`linkSuggestions(deps: { colours: Pick<ColourRepository, 'linkSuggestions'>; spoolman: Pick<SpoolmanDirectory, 'filaments'> }): Promise<Map<string, LinkSuggestion>>`.

- [x] Tests: a new profile gets the earlier one's links; linking one filament ends the proposal; a filament Spoolman does not list is left out; one with none left is absent.
- [x] Implement, run, commit.

### Task 3: Waiting starts

**Files:** `packages/api/src/player-check.ts`, `player-runtime.ts`, `scheduler-decisions.ts`, `routes/scheduler.ts`, `errors.ts`; tests in the player e2e test that covers `saveCompatibility`.

- [x] Tests: a waiting start carries `suggestion`; confirming with `links` links exactly those and starts; `links` for another profile answers 400 `invalid_request`; without `filaments.map` 403.
- [x] Implement, run, `pnpm api:generate`, commit.

### Task 4: Web

**Files:** Create `packages/web/src/features/production/SuggestedLinks.tsx`; modify `FilamentsView.tsx`, `queries.ts`, `scheduler/StartConfirmation.tsx`, `app/api.ts`; tests beside them.

- [x] Tests: the dialog sends `links` by default when the loaded filament is in the proposal; "This time only" sends `{}`; without `filaments.map` there is no choice; a loaded filament outside the proposal warns and offers no links; the Filaments card links with one press.
- [x] Implement, run, `pnpm i18n:extract`, Ukrainian messages, commit.

### Task 5: Documentation and render

- [x] `docs/user` EN and UK: `daily-work/confirm-starts.md` and `getting-started/first-print.md` where profiles are described; stamps; shots that change.
- [x] Render the dialog and the page at 1440 and 390 px and go through the style guide's Review section.
