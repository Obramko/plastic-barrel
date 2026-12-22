# The loaded filament and the plate's profile Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Saving a link does the same in the app, the chat bot and a start by hand, and automatic starts compare the loaded filament with the plate's filament profile.

**Architecture:** Two pull requests. Part A moves "what to link for a profile without links" into one core function that the confirmation route uses, and lets a start by hand carry the links a person saw. Part B adds one core function that judges a filament against a slot's profile; the player asks it for each head next to the colour rules, passes plates of another material over and holds unlinked ones for a person.

**Tech Stack:** TypeScript, Fastify and TypeBox (api), React and Lingui (web), vitest, the Moonraker and Spoolman simulators.

**Spec:** Part A: `docs/superpowers/specs/2026-12-22-profile-link-suggestions-design.md`. Part B: `docs/superpowers/specs/2026-11-23-scheduler-rethink-design.md` 6.5a and 10.4, `docs/superpowers/specs/2026-12-10-untracked-filament-design.md` 8.3.

## Global Constraints

- Build only after the coordinator's "go". Each part starts from the newest `origin/main`. No migration in either part.
- Part B starts once "plates on several heads" (`docs/superpowers/plans/2026-12-22-plates-on-several-heads.md`) is merged: it builds on that plan's `packages/api/src/head-fit.ts`. Part A can go before or after; both touch `routes/scheduler.ts` and `player-check.ts`, so whichever is second rebases.
- `nice -n 19`, `--maxWorkers=1`, only touched tests and the package's typecheck. No full `pnpm check`.
- API changes only add fields and enum values. `openapi.json` and `schema.d.ts` come from `pnpm api:generate`.
- English in the repository, cats and cat toys in examples, Ukrainian UI texts with «ви».

## Review Focus

- The spool changes from Tabby White to Tabby Grey, both unlinked, between the wait and the press: the old confirmation starts nothing. Task 4.
- Spoolman says "PLA+" and the profile "PLA", without a link: a person is asked, the plate is not passed over in silence. Task 3.
- Two entries on a list, white PLA and black PETG, and a PETG plate in a row that wants white: neither entry suits both, so the plate is passed over. Task 4.
- Spoolman is unreachable: the loaded spool's own material still decides, and a missing filament name shows as "Filament 12", never as an empty string. Tasks 1 and 4.
- A person without `filaments.map` sees every warning, gets no link choice and can still start this time only. Tasks 2 and 5.

---

## Part A: one way to save a link

### Task 1: The confirmation and the bot link the whole proposal

**Files:** Modify `packages/core/src/production/profile-links.ts`, `packages/api/src/{link-suggestions,player-check,player-runtime,schemas,scheduler-decisions}.ts`, `packages/api/src/routes/{scheduler,colours}.ts`, `packages/channel-kit/src/{start-confirmation,messages}.ts`. Tests: `profile-links.test.ts`, `routes/scheduler.test.ts`, `packages/ext-telegram/src/start-confirmation.test.ts`.

**Interfaces:** Produces

```ts
// core/production/profile-links.ts
/** What "save the link" makes for a profile: the whole proposal when it holds the loaded filament, else the loaded one. */
export function linksToSave(loaded: string | null, suggestion: Pick<LinkSuggestion, 'filamentIds'> | null): string[];
// api: LinkSuggestionSchema gains
filaments?: Array<{ id: string; name: string }>;
// api: `linked` entries of the confirmation answer gain
filamentName: string;
```

`linkSuggestions` fills `filaments` from the Spoolman list as vendor and name, with the effect in brackets as `StartConfirmation.tsx` writes it, and "Filament 12" for one it cannot name. The route reads the suggestion from the waiting decision's `details`, so it links what the chat showed.

- [ ] Tests, `linksToSave`: `('1', ['1','2'])` gives `['1','2']`; `('3', ['1','2'])` gives `['3']`; `('1', null)` gives `['1']`; `(null, ['1','2'])` gives `[]`.
- [ ] Tests, route: `saveCompatibility` with black loaded links black and orange and names both in `linked`; with white loaded it links white alone; a profile someone linked during the wait is left as it is; an explicit `links` entry still wins for its profile.
- [ ] Tests, bot, in Ukrainian and English: the three rows of the spec's table give the three lines; no line for a reader without `filaments.map` except the warning about the closest earlier profile; the answer to the press reads "Старт підтверджено, пов’язано: Tabby Black і Tabby Orange."; an older server's answer without names falls back to today's text.
- [ ] Run them and see them fail, implement, run `nice -n 19 pnpm exec vitest run packages/core/src/production/profile-links.test.ts packages/api/src/routes/scheduler.test.ts packages/ext-telegram/src/start-confirmation.test.ts --maxWorkers=1`, typecheck the four packages.
- [ ] Commit `feat: the chat bot links every filament of the profile`.

### Task 2: A print started by hand offers the same links

**Files:** Modify `packages/api/src/routes/print-start.ts`, `packages/web/src/features/printing/{StartDialog,SpoolWarnings}.tsx`, `packages/web/src/features/scheduler/{StartConfirmation.tsx,startLinks.ts}`. Tests: `routes/print-start.test.ts`, `Printing.test.tsx`, `StartConfirmation.test.tsx`.

**Interfaces:** The start body's `spool` gains `links?: Array<{ filamentProfileId: string; filamentIds: string[] }>` with the confirmation route's limits; it needs `filaments.map`. The dialog reads proposals with the existing `linkSuggestionsQuery`, so the preview does not change. `startLinks` gains `loadedOnly: Array<{ filamentProfileId: string; filamentId: string }>`, the profiles whose proposal lacks the loaded filament.

- [ ] Tests, route: `links` for a version's profile without links saves them and starts; for a profile of another version, or one with links, 400 `invalid_request`, nothing linked, no run; without `filaments.map` 403 `override_needed`; `save: true` alone still links the loaded filament.
- [ ] Tests, dialog: black loaded shows **Link as Tabby PETG 18 September** with both names and sends `links`; white loaded shows the second warning and **Save the link** sends `save`; a profile with links of its own keeps today's choice; **This time only** is chosen from the start in all three; on Twins the slot of T1 is judged by T1's spool.
- [ ] Tests, confirmation: white loaded with `filaments.map` shows the warning and the choice **Link Tabby White** / **This time only**, the second one chosen; without the permission the warning alone.
- [ ] Read `docs/design/style-guide.md`, implement, `pnpm i18n:extract`, Ukrainian messages, `pnpm i18n:check`, `pnpm api:generate`. Render both dialogs at 1440 and 390 px in both languages and go through the guide's Review section.
- [ ] Documentation: `docs/user/en/daily-work/confirm-starts.md`, `daily-work/chat-bot.md` and `getting-started/first-print.md`, then the Ukrainian pages, `pnpm docs:user --stamp` for each and `pnpm docs:user --check`. Retake a shot only where a changed line shows.
- [ ] Commit `feat: a print by hand links every filament of the profile`. Rebase, run the touched tests once more, open the pull request. Do not merge.

---

## Part B: automatic starts look at the profile

### Task 3: One function that judges a filament for a slot (core)

**Files:** Create `packages/core/src/production/filament-fit.ts` and `filament-fit.test.ts`. Modify `packages/core/src/production/scheduler-input.ts`, `scheduler/model.ts`, `index.ts`.

**Interfaces:** Produces

```ts
export type FilamentFit = 'fits' | 'confirm' | 'other_material';
/** A slot of a plate as its profile describes it; `PlateSlot` gains `filamentProfileId`. */
export type SlotProfile = Pick<PlateSlot, 'filamentProfileId' | 'compatibleFilamentIds' | 'material'>;
/** What may be loaded: a spool's filament, or one entry of a list without tracking. */
export interface HeldFilament { profileId: string | null; filamentIds: string[]; materials: string[] }
export function sameMaterial(a: string, b: string): boolean;
export function filamentFit(slot: SlotProfile, held: HeldFilament, materialOf: (filamentId: string) => string | null): FilamentFit;
```

`filamentFit` answers `fits` for the slot's own profile or a shared linked filament; else `confirm` when a held material is the same as the profile's or as that of a filament linked to it, or when either side names no material; else `other_material`. `sameMaterial` splits lower-case names into runs of letters and digits.

- [ ] Tests, `sameMaterial`: true for PLA/PLA+, PLA/PLA-CF, "Silk PLA"/PLA, "PLA Matte"/"PLA Silk", " petg "/PETG; false for PETG/PET, PLA/PETG, PLA-CF/PETG-CF, ABS/ASA.
- [ ] Tests, `filamentFit`, for a PETG profile linked to black and orange: black fits; white PETG confirms; grey PLA is `other_material`; a PLA filament that is linked fits; a filament with the material of a linked one confirms although the profile's material differs. For a profile without links: PETG confirms, PLA is `other_material`. For a list entry: the slot's own profile fits, also without links; an entry sharing orange fits; Whiskers PETG confirms; Cat PLA is `other_material`.
- [ ] Run, implement, run, core typecheck. Commit `feat: judge a filament against a plate's profile`.

### Task 4: The player passes over, waits or starts (api)

**Files:** Modify `packages/api/src/{head-fit,player-input,player-check,player-runtime,scheduler-decisions}.ts`, `routes/scheduler.ts`, `docs/api/errors.md`, `packages/core/src/player/{model,player}.ts`. Tests: `head-fit.test.ts`, `player-input.test.ts`, `player-runtime.test.ts`, `routes/scheduler.test.ts`, new `player-spool-fit.e2e.test.ts`.

**Interfaces:** Consumes `filamentFit`. Produces

```ts
// core/player/model.ts
export type ConfirmReason = 'block' | 'pause_change' | 'filament_unmapped' | 'filament_not_linked';
interface DecidePrinter {
  /** Why its filament needs a person for this plate of the row; none when left out. */
  confirms?(row: Pick<QueueRow, 'rules' | 'orderId'>, plateId: string): ConfirmReason[];
  /** Whether its filament meets the row's colour rules alone, for counting a print by hand. */
  meetsRules?(row: Pick<QueueRow, 'rules' | 'orderId'>, plateId: string): boolean;
}
// api/head-fit.ts: PlateFilament.slots carry SlotProfile
export function headFit(holds: HeadFilament, rules: Record<string, ColourRule[]>, slots: readonly PlateFilament['slots'][number][], orderId: string | null, context: HeadContext): FilamentFit | 'colour';
// api: beside unmappedSlots, optional in the schema
notLinkedSlots?: Array<{ slot: number; tool: number | null; filamentProfileId: string; filamentProfileName: string; filamentId: string | null; filamentName: string | null }>;
```

`headFit` tests the colour rules and the profile on the same filament and keeps the best answer among those the rules take. `misfitTools` counts `colour` and `other_material`. `startOf` adds `confirms` to `plate.confirm`, which keeps `pause_change`; `filament_unmapped` moves from `decidePlate` to `confirms`, so a profile on the list needs no confirmation without links. `rowsRefusingSpool` reads `meetsRules`. A `Wait` keeps which filaments were loaded and begins again when they change. `saveCompatibility` also links `notLinkedSlots` to their `filamentId`; null, as for a list, links nothing. The check refuses with `other_material`.

From the finished code of "plates on several heads": `headFit` stands beside `headTakes`, which stays the answer for the colour rules alone and is what `meetsRules` asks. `DecidePrinter.takes` is "no misfits", so without `meetsRules` the material rule would reach `rowsRefusingSpool`. The filament of a slot comes from `headStarts(view, slots)`, in `confirmDetails` and in the route's `confirm`. That `confirm` reads the version only for `filament_unmapped` and links only profiles without links; both conditions widen for `filament_not_linked`.

- [ ] End-to-end tests on the simulator with a PLA profile linked to black PLA and grey PETG loaded. These reproduce today's behaviour, so the first and third fail before the change (they start a run now):
  1. a row without a rule: no run, sentence "Nothing in Whiskers's queues fits its grey PETG."; a second row with a PETG plate starts;
  2. a row that asks for PLA: nothing starts, as today;
  3. pink PLA loaded: the decision waits with `filament_not_linked`; `saveCompatibility` links pink and starts; the next plate starts by itself;
  4. pink PLA, confirmed without saving: it starts, and the next plate waits again.
- [ ] Tests, `headFit`: the table of untracked design 8.3; the white PLA and black PETG list from Review Focus gives `other_material`; a known spool without a filament id and an empty context give `fits`.
- [ ] Tests, runtime: a wait for white is replaced by one for grey, and a confirmation given for white starts nothing; putting on black, which is linked, starts the plate without a press; the wait stays the same while only the spool's weight changes.
- [ ] Tests: `rowsRefusingSpool` does not list the row without a rule while PETG is loaded; the check answers `other_material` for a spool changed after the decision; a stored decision without `notLinkedSlots` passes the schema; an outside scheduler's start for pink waits with the same reason.
- [ ] Run, implement, run, typecheck of core and api. Commit `feat: automatic starts compare the filament with the profile`.

### Task 5: What people see

**Files:** Modify `packages/web/src/features/scheduler/{StartConfirmation.tsx,startLinks.ts,decisionText.tsx}`, `packages/channel-kit/src/{start-confirmation,messages}.ts`, with their tests and the message catalogs.

Texts, English first: the line "Tabby White is not linked to the filament profile Tabby PETG 18 September; a person confirms the spool."; the choice **Link Tabby White** with "Later starts need no confirmation." and **This time only**, the first chosen, and the button **Link and start**; without tracking "Whiskers PETG is not on Mittens's list of filaments; a person confirms the start. Add it to the list to start such plates without a question." with **Confirm start** alone. "Needs you" keeps "spool to confirm".

- [ ] Tests, web: both cases, with and without `filaments.map`; the dialog sends `saveCompatibility: true` for the link.
- [ ] Tests, bot: `filament_not_linked` gives **This time only** and **Save this compatibility**, the second only with `filaments.map` and a known filament; a list gives **Confirm start** alone.
- [ ] Read the style guide, implement, `pnpm i18n:extract`, Ukrainian messages, `pnpm i18n:check`, `pnpm api:generate`. Render at 1440 and 390 px in both languages and go through the Review section.
- [ ] Documentation: `confirm-starts.md` (a second case of "spool to confirm"), `scheduler.md` (another material is passed over), `spools.md` (what the list decides), then Ukrainian, `--stamp`, `--check`. Update the last bullet of section 9 in the untracked filament per head design, which says the player does not compare.
- [ ] Commit `feat: link a loaded filament from the waiting start`. Move this plan to `plans/done/` once both parts are in. Rebase, run the touched tests, open the pull request. Do not merge.
- [ ] Report what was decided without the owner and what no real printer has checked.
