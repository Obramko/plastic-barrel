# Spool label Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show a spool the same way everywhere in the web app and the chat bots: a colour swatch, a first line chosen by a farm setting, and a second line of maker, number, comment and grams.

**Architecture:** The adapter reads the filament name, the maker, the multi-colour codes and the spool comment from the Spoolman answer it already gets. They ride on the core `Spool` to the printer view and the start preview. Core holds the one rule for what a label says (`spoolLabelParts`). The web app draws it with one `SpoolLabel` component, and the server hands the same parts to the bots.

**Tech Stack:** TypeScript, TypeBox and Fastify (api), React with React Aria, Tailwind and Lingui (web), vitest.

**Spec:** `docs/superpowers/specs/2026-12-16-spool-label-design.md`

## Global Constraints

- Four farm settings: `spoolTitle` (`filament` | `colourName`, default `filament`), `spoolShowVendor` (`on`), `spoolShowNumber` (`on`), `spoolShowComment` (`off`); scopes `['farm']`; no migration.
- The number reads `№1378` in both languages.
- The second line is joined with ` · `; a field with no value is left out.
- The first line in `filament` mode is the filament name, with ` {material}` appended when the name does not contain the material (case ignored).
- A hand-entered filament: first line "{material}, {typed colour}" in both modes, and "Entered by hand" in place of the Spoolman fields.
- The visit "Take" line uses the first line and the maker only.
- Run tests one worker under `nice -n 19`; only the tests of what you touch.

## Review Focus

- A filament name that already holds the material in another case ("whiskers red petg"): the material is not appended twice. Pinned in Task 1.
- A printer on another Spoolman (`filamentId` null) in `colourName` mode: it falls back to the filament name and never shows an empty title. Pinned in Task 1.
- A multi-colour filament with `color_hex` absent: the swatch draws the multi codes and not an empty ring. Pinned in Tasks 2 and 5.
- A 60-character filament name in the start dialog at 390 px: the button stays on screen, and the page does not scroll sideways. Checked on the render in Task 8.
- A hand-entered colour such as "orange" never becomes `#orange`. Pinned in Task 6 (StartConfirmation).

---

### Task 1: Core label rule and settings

**Files:**
- Create: `packages/core/src/spool-label.ts`, `packages/core/src/spool-label.test.ts`
- Modify: `packages/core/src/spools.ts` (Spool), `packages/core/src/adapter.ts` (SpoolReading), `packages/core/src/settings.ts`, `packages/core/src/settings.test.ts`, `packages/core/src/index.ts`, `packages/api/src/routes/settings.ts` (field descriptions)

**Interfaces:**
- Produces, on `SpoolReading` and so on `Spool`, all optional so existing fixtures stay valid:
  `filamentName?: string | null; vendor?: string | null; comment?: string | null; multiColourHexes?: string[] | null; multiColourKind?: 'coaxial' | 'longitudinal' | null`.
- Produces `SPOOL_TITLES = ['filament', 'colourName']`, `type SpoolTitle`.
- Produces `interface SpoolLabelFacts { source: 'spoolman' | 'manual'; id: string | null; material: string; colour: string; filamentName?: string | null; vendor?: string | null; comment?: string | null; colourName: string | null }`.
- Produces `type SpoolLabelSettings = Pick<Settings, 'spoolTitle' | 'spoolShowVendor' | 'spoolShowNumber' | 'spoolShowComment'>`.
- Produces `interface SpoolLabelParts { title: string; manual: boolean; vendor: string | null; number: string | null; comment: string | null }`. The fields are null when switched off or empty. `number` is the bare id.
- Produces `spoolLabelParts(facts: SpoolLabelFacts, settings: SpoolLabelSettings): SpoolLabelParts`.
- Produces `spoolDetailText(parts: SpoolLabelParts): string`, which joins title, vendor, `№{number}` and comment with ` · `. The bots use it.
- Produces `filamentWords(facts, settings): string`, the title plus ` · vendor` when the vendor is on. Used by the Take line.

- [ ] Test `spool-label.test.ts`:
  - filament mode, `{filamentName:'Whiskers Red', material:'PETG'}` → title `'Whiskers Red PETG'`;
  - `'whiskers red petg'` stays as is;
  - colourName mode with `colourName:'red'` → `'PETG, red'`; with colourName null and filamentName set → filament title;
  - no filament name and no colour name → `'PETG'`;
  - manual `{colour:'orange'}` → `'PETG, orange'` and `manual: true` in both modes;
  - defaults give vendor and number and no comment;
  - turning every field off gives all null;
  - an empty-string vendor → null;
  - `spoolDetailText` → `'Whiskers Red PETG · Meow Filaments · №1378'`;
  - `filamentWords` → `'Whiskers Red PETG · Meow Filaments'`.
- [ ] Settings test: the new defaults appear in the `DEFAULT_SETTINGS` expectation.
- [ ] Implement, export from the index, and add the four route field descriptions. Run `pnpm exec vitest run packages/core/src/spool-label.test.ts packages/core/src/settings.test.ts` and confirm PASS.
- [ ] Commit `feat(core): one rule for what a spool label says`.

### Task 2: Adapter reads the label facts

**Files:** Modify `packages/adapter-moonraker/src/normalize.ts` (`spoolFrom`, `spoolsFrom`). Test in `normalize.test.ts`.

**Interfaces:** Consumes the optional `SpoolReading` fields from Task 1.

- [ ] Test: a proxy answer with `filament.name 'Whiskers Red'`, `filament.vendor.name 'Meow Filaments'`, `multi_color_hexes 'FF0000,00FF00'`, `multi_color_direction 'coaxial'`, `comment 'dried 12.12'` → `filamentName`, `vendor`, `multiColourHexes ['#ff0000','#00ff00']`, `multiColourKind 'coaxial'`, `comment`.
- [ ] Test: absent fields → null, and an empty comment → null.
- [ ] Implement it, reusing the hex parsing that `spoolman-client.ts` `filamentFrom` uses: move it to core `production/spoolman.ts` as `multiColourOf(filament)` if it is not there already. Run the adapter tests and confirm PASS. Commit.

### Task 3: API carries the facts

**Files:**
- `packages/api/src/schemas.ts` (PrinterView spool);
- `routes/print-start.ts` (SpoolView);
- `start-checks.ts` (`stockSpool`: filament name, vendor, multi codes from the farm filament);
- `spoolman-client.ts` (`stockSpoolFrom` reads `comment`);
- core `SpoolmanStockSpool.comment?: string | null`;
- `routes/spool-list.ts` (SpoolRow `comment`);
- `packages/sdk` (via `pnpm api:generate`).

- [ ] Tests:
  - the printer view route returns the five fields, null for a manual spool;
  - the start preview's tool spool carries the farm filament's name and maker;
  - `GET /api/spools` carries `comment`.
  Extend the existing route tests next to each file.
- [ ] Implement the fields as `Nullable(...)`, always present in the answer.
- [ ] Run `pnpm api:generate` and the touched route tests, then commit.

### Task 4: Bots name the spool by the setting

**Files:**
- `api/src/player-check.ts` and `scheduler-decisions.ts` (`loadedSpool.label: { title, vendor, number, comment }`);
- `api/src/routes/visit-messages.ts` (`takeOf(spools, names, settings)` using `filamentWords`);
- `channel-kit/src/start-confirmation.ts` and `messages.ts` (`confirmSpool` takes the joined detail text).

- [ ] Tests:
  - player-check details give `label.title 'Whiskers Red PETG'` under default settings;
  - `takeOf` gives `'Whiskers Red PETG · Meow Filaments'`;
  - channel-kit renders "Confirm … : Whiskers Red PETG · Meow Filaments · №1378" in en and uk.
- [ ] Implement it. Keep the old `material`, `colour` and `colourName` fields for clients that read them. Run `api:generate` and the touched tests, then commit.

### Task 5: Web `SpoolLabel`

**Files:**
- Create: `packages/web/src/features/spools/SpoolLabel.tsx`, `SpoolLabel.test.tsx`, `spoolSwatch.tsx` (the `SpoolDisc` drawing moved out of `SpoolCard.tsx`, sizes `line` 28 px with a hub, `tile` 16 px).
- Modify `spoolTitle.ts` to hold `useSpoolLabel()`.

**Interfaces:**
- `useSpoolLabel(): (facts: WebSpoolFacts) => { parts: SpoolLabelParts; hexes: string[]; kind: 'coaxial' | 'longitudinal' | null }`. `WebSpoolFacts` is a printer spool, a start preview spool or a picker row. It reads the four settings from `useSettings().data.effective`, and the named colours from the filaments query only in `colourName` mode or for a manual spool's swatch.
- `<SpoolLabel spool={…} size="line" | "tile" left={grams | null} />`. The second line is translated: `№{number}`, "≈ {left} g left", "Entered by hand". Each field sits in a `whitespace-nowrap` span, so the line wraps between fields.

- [ ] Tests:
  - renders "Whiskers Red PETG" and "Meow Filaments · №1378 · ≈ 728 g left";
  - `spoolShowNumber: 'off'` hides №;
  - the manual spool line;
  - tile size shows the title only;
  - a multi-colour spool's disc draws a gradient.
- [ ] Implement, run the tests, commit.

### Task 6: Web places use the label

Swap in `SpoolLabel` or the title text at each place, and update each place's tests:

- `printing/StartDialog.tsx` (`SpoolLine`; on a phone the button gets its own full-width row);
- `printing/ToolSpools.tsx`;
- `printer/SpoolCard.tsx` (title line; keeps the meter and the coextruded words);
- `farm/PrinterTile.tsx` (tile size, under the state, cards styles only);
- `farm/PrinterTables.tsx`, `condition/columns.tsx`, `printing/PrinterChooser.tsx`, `queues/PlatesIntoQueue.tsx` (title text);
- `spools/SpoolPicker.tsx` (option, and the conflict texts with №);
- `printer/SpoolHistory.tsx`;
- `scheduler/StartConfirmation.tsx`;
- `spools/UnlinkDialog.tsx`, `printer/warningText.ts`, `printing/PauseChange.tsx` (№).

- [ ] Run the touched test files plus `pnpm --filter @plastic-barrel/web typecheck`, then commit one per area: dialogs, printer page, farm, picker and history.

### Task 7: The setting

**Files:** `packages/web/src/features/settings/ExternalServices.tsx`, which gets a new `SpoolDisplay.tsx` with its test.

- [ ] Test: the part shows under a configured Spoolman. Choosing "Farm colour name" saves `spoolTitle: 'colourName'`. The example follows the choice. The part is hidden while Spoolman is unconfigured.
- [ ] Implement it with `SegmentedControl`, three `Checkbox` and `useSaveSettings().farm`. The example is the first printer with a Spoolman spool from the farm list, else an illustration "Whiskers Red PETG".
- [ ] Run `pnpm i18n:extract`, write the Ukrainian, run `pnpm i18n:check`, commit.

### Task 8: Docs, shots, review

- [ ] Update `docs/user/{en,uk}/getting-started/spoolman.md` (new part "How a spool is shown"), `daily-work/spools.md` (the Filament panel words) and `daily-work/chat-bot.md` (Take line). Run `pnpm docs:user --stamp` for each uk page and `pnpm docs:user --check`.
- [ ] Retake the shots: `pnpm docs:screenshots --only spool-untracked,spool-unlink,farm-overview,farm-phone,filaments-colour-names`, plus a new `spoolman-spool-display` shot of the setting. Look at each.
- [ ] Style guide review on the rendered start dialog, a tile and the setting at 1440 and 390 in both languages.
- [ ] Commit, then open the PR.
