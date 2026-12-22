# Filament effects implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A filament has an effect (matte, glow, silk…) next to its colour, colour rules can ask for
effects, and the suggestions dialog finds them.

**Architecture:** Two new tables hold the farm's effects and each filament's mark. A colour rule gets an
`effects` field that core judges in the same two functions as materials (`resolveRule`, `lotMatches`),
so orders, rows, the spool chooser and the player follow without code of their own. A second pure
matcher suggests effects beside the colour matcher; the route joins both answers, and the AI is asked
for both in one prompt.

**Tech Stack:** TypeScript on Node 24, Kysely and PostgreSQL, Fastify with TypeBox, React with
react-aria-components, TanStack Query and Lingui, vitest.

**Spec:** `docs/superpowers/specs/2026-12-21-filament-effects-design.md`

## Global constraints

- One effect per filament. No mark counts as ordinary. The stored mark for ordinary is a row with a null
  effect.
- `effects` in a rule: null is any effect, else a list of one or more effect ids or `ordinary`. The
  default and the migration's value is null. The mode `filament` stores null.
- The twelve built-in effects, their names in both languages and their words are the table in the spec,
  copied exactly.
- An effect found by a word is certain; one named by the AI only, one of two matched words, one the AI
  contradicts and a new one are not. A new effect is never ticked.
- The AI limits stay: 40 filaments a batch, 4 batches at a time, 60 seconds, no retries.
- Nothing is written to Spoolman.
- Permissions: `catalog.manage` for the list, `filaments.map` for marks.
- Every new table and column gets `describeTable`; run `pnpm docs:schema` after the migration. Take the
  next free migration number when the branch is rebased before the PR is merged.
- UI follows `docs/design/style-guide.md`; strings go through Lingui, the Ukrainian catalog on «ви».
- Cat-toy examples only.
- Tests: run the touched package's tests and typecheck while working; one full `pnpm check` at the end.

## Review focus

1. A rule of the mode *any filament* with an effect. Core answers early for `any`, and the queue row
   editor drops `any` rules without materials; both would lose the effect without a word. Pinned in
   Tasks 2 and 4.
2. An order whose effects alone change: `rulesKey` decides whether its queue rows follow. Pinned in
   Task 2.
3. Spoolman is down: a matte-only rule still refuses a filament marked glow, since marks are the farm's
   own. Pinned in Task 2.
4. An effect is deleted while the suggestions dialog is open: its rows fail with a reason, the others
   apply. Pinned in Task 6.
5. A tab on the old build saves an order: its rules come without `effects` and keep the stored ones.
   Pinned in Task 2.
6. A kiosk opens the spool chooser: it may read the effects. Pinned in Task 3.

---

### Task 1: Effects and marks in core and the database

**Files:**
- Create: `packages/core/src/production/effects.ts` and its test,
  `packages/db/src/migrations/0159-filament-effects.ts` and its test, `packages/db/src/effects.ts` and
  its test
- Modify: `packages/core/src/index.ts`, `packages/db/src/index.ts`, `packages/db/src/migrations.ts`,
  `packages/db/src/database.ts`, `docs/schema.md`

**Interfaces:**
- Produces in core:

```ts
export const ORDINARY = 'ordinary';
export type BuiltinEffect = 'matte' | 'silk' | 'transparent' | 'glitter' | 'glow' | 'neon'
  | 'metallic' | 'wood' | 'marble' | 'chameleon' | 'pearl' | 'thermochromic';
export interface FilamentEffect {
  id: string;
  /** Which of the twelve it is; null for one a person added. */
  builtin: BuiltinEffect | null;
  /** Null shows the built-in name in the reader's language. */
  name: string | null;
  otherNames: string[];
  filamentIds: string[];
}
export function effectName(effect: Pick<FilamentEffect, 'builtin' | 'name'>, language: Language): string;
/** By filament id: an effect id or ORDINARY. A filament without an entry is not marked. */
export type EffectMarks = ReadonlyMap<string, string>;
/** "Orange · Glow"; the colour alone without an effect. */
export function colourWithEffect(colour: string, effect: string | null): string;
```

- Produces in db: `class EffectRepository { list(); create({ name, otherNames? }); change(id, { name?,
  otherNames? }); delete(id); mark(filamentId, effectId | null, filaments);
  marks(): Promise<Map<string, string>> }`. `mark` with null stores ordinary.

Tables: `filament_effects` (id, builtin text unique null, name text null, other_names text[], created_at;
a check that `builtin` or `name` is set) and `effect_filaments` (filament_id primary key, effect_id null
references `filament_effects` on delete cascade). `order_colour_rules` and `queue_row_colour_rules` get
`effects text[] null`.

- [ ] Test (core): `effectName({ builtin: 'glow', name: null }, 'uk')` is `Світний`, `'en'` is `Glow`;
  with `name: 'Night light'` both are `Night light`. `colourWithEffect('Orange', 'Glow')` is
  `Orange · Glow`.
- [ ] Test (migration): after `up` there are twelve effects; each has a null name and holds in
  `other_names` its names in both languages and the words of the spec's table; an order rule and a row
  rule written before `up` have `effects` null; `down` restores the old shape.
- [ ] Test (db): `create({ name: 'SATIN' })` throws `name_taken` (a word of silk), so do `create({ name:
  'ordinary' })` and `create({ name: 'Звичайний' })`; `create({ name: 'Photochromic' })` works; renaming
  glow to `Night light` keeps its words; renaming it to its own word `Glow` works.
- [ ] Test (db): `mark('7', glow.id, …)` then `mark('7', matte.id, …)` leaves filament 7 with matte only;
  `mark('7', null, …)` gives `marks().get('7') === 'ordinary'`; an unknown filament throws
  `unknown_filament`, an unknown effect `not_found`.
- [ ] Test (db): deleting an effect named by an order's rule, and one named only by a row outside orders,
  throws `in_use` with the order's or the queue's name; deleting an unused one drops its marks.
- [ ] Implement. The migration spells the twelve out itself instead of importing core, so a later change
  of core cannot change it. The word check takes the table lock and comparison of `wordsFreeOrThrow` in
  `packages/db/src/colours.ts`; move the shared part to a function both use.
- [ ] Run `pnpm exec vitest run packages/core/src/production/effects.test.ts packages/db/src/effects.test.ts
  packages/db/src/migrations` and `pnpm docs:schema`; commit `feat: effects of filaments`.

### Task 2: Effects in colour rules

**Files:**
- Modify: `packages/core/src/production/colour-rules.ts`, `packages/db/src/orders.ts` (`readOrders`,
  `loadOrders`, `rulesKey`, `writeOrderParts`, the row update, `checkParts`), `packages/db/src/queues.ts`,
  `packages/api/src/routes/orders.ts`, `packages/api/src/routes/queues.ts`,
  `packages/api/src/routes/colours.ts` (preview), `packages/api/src/errors.ts`, and the fixtures that
  build a `ColourRule` or a `ColourWorld`
- Test: `packages/core/src/production/{colour-rules,order-needs}.test.ts`,
  `packages/db/src/{orders,queues}.test.ts`, `packages/api/src/routes/{orders,queues,colours}.test.ts`

**Interfaces:**
- Consumes: `ORDINARY`, `EffectMarks`.
- Produces: `ColourRule.effects: string[] | null`; `ColourWorld.effects: EffectMarks`. In the API the
  field is always present on output and optional on input. The db write functions take
  `RuleInput = Omit<ColourRule, 'effects'> & { effects?: string[] | null }`: undefined becomes null in a
  new rule, and in an update the stored effects of the same part and role.

- [ ] Test (core), `lotMatches` with filament 1 not marked, 2 ordinary, 3 matte: the four rows of the
  spec's table "What takes what", with 1 and 2 behaving the same.
- [ ] Test (core): `{ mode: 'any', materials: null, effects: [matte] }` takes 3 and refuses 1; a lot of
  filaments 1 and 3 is refused; lots of the kinds `named` and `unknown` are refused by it and taken with
  `effects: null`.
- [ ] Test (core): with `filaments: null` (Spoolman never reached) the matte rule still refuses 1.
- [ ] Test (core): `resolveRule` for `named` and `hex` leaves out filaments of other effects; for `any`
  with effects it gives one group of the known filaments that fit, for `any` without effects it stays
  null.
- [ ] Test (db): an order keeps its effects through create, read and update; the mode `filament` stores
  null; an empty list throws `invalid_rule`. Changing only the effects of an order changes the rules of
  its queue row, and leaves a row whose rules a person changed.
- [ ] Test (db), for an order and for a queue row: an update without `effects` of a rule stored with matte
  keeps matte, also when its colours change; with `effects: null` it becomes any; a role that had no rule
  gets null; a rule turned to the mode `filament` gets null.
- [ ] Test (api): creating an order without `effects` answers with `effects: null`; `effects: []` answers
  400 `effects_empty`; an id that is no effect answers 400 `unknown_effect`. The preview with
  `mode: 'any', effects: ['ordinary']` leaves the matte filament out.
- [ ] Implement one `effectFits(rule, world, filamentId)` beside `materialFits` and call it wherever that
  one is called. In `lotMatches` the check goes before the early answer for `any`.
- [ ] Run the tests named above and the typecheck of `core`, `db` and `api`; commit
  `feat: colour rules can ask for effects`.

### Task 3: The effects API and effects next to colour names

**Files:**
- Create: `packages/api/src/routes/filament-effects.ts` and its test
- Modify: `packages/api/src/app.ts`, `packages/api/src/colour-names.ts` and its callers
  (`player-input.ts`, `player-check.ts`, `routes/visit-messages.ts`), `routes/colours.ts`
  (`SpoolmanFilamentSchema`, the filament list), `routes/spool-list.ts`,
  `packages/core/src/production/{filament-maps,spool-list}.ts`, the generated SDK
- Test: also `packages/core/src/production/{filament-maps,spool-list}.test.ts`,
  `packages/api/src/routes/spool-list.test.ts`

**Interfaces:**
- Consumes: `EffectRepository`, `effectName`, `colourWithEffect`.
- Produces: the routes of the spec's section API; in filament and spool answers
  `effect: { id, builtin, name } | null` and `ordinary: boolean` (a person said so);
  `colourNamesOf(colours, effects, language)`, whose names carry the effect.

- [ ] Test (api): `PUT /api/filaments/7/effect { effectId }` marks, `{ effectId: null }` gives
  `ordinary: true` and `effect: null` in the filament list. Without `filaments.map` it answers 403, and
  `POST /api/filament-effects` does so without `catalog.manage`.
- [ ] Test (api): a kiosk reads `GET /api/filament-effects`.
- [ ] Test (core): the search `світн` finds a filament and a spool marked glow; the callers pass the
  effect's name in both languages, so the search does not depend on the reader's.
- [ ] Test (api): `colourNamesOf` gives `Orange · Glow` for a marked filament with a colour name, nothing
  for a marked one without, `Orange` for an ordinary one; with the farm's language `uk` the effect is
  `Світний`.
- [ ] Implement, run `pnpm api:generate` and the tests; commit `feat: API for filament effects`.

### Task 4: Effects in the rule form and in rule lines

**Files:**
- Create: `packages/web/src/features/production/EffectChips.tsx`,
  `packages/web/src/features/production/effects.ts`
- Modify: `queries.ts`, `ColourRuleEditor.tsx`, `OrderForm.tsx`, `RulePreview.tsx`, `OrderDetail.tsx` in
  `features/production`; `RowColour.tsx`, `RowLine.tsx` in `features/queues`; the message catalogs
- Test: `features/production/Orders.test.tsx`, `features/queues/Queues.test.tsx`

**Interfaces:**
- Produces: `filamentEffectsQuery(api)`; `useEffectName(): (effect) => string` in the page's language;
  `useEffectsText(): (effects: string[] | null) => string` giving `matte, glow` or an empty string.

- [ ] Test: with filaments marked matte and glow, the form shows the chips Ordinary, Matte, Glow, Any
  effect, with Any effect on. Pressing Matte turns Any effect off and the saved body has
  `effects: [matte]`; pressing it again brings Any effect back and the body has null.
- [ ] Test: no marked filament and a rule without effects show no Effect group; a rule that names glow
  shows the group with Glow although no filament has it.
- [ ] Test: the mode *Exact filaments* has no Effect group. Switching to it and saving sends null.
- [ ] Test: a queue row rule of the mode `any`, any material and matte is saved with its effect.
- [ ] Test: a row and an order show `orange, red · matte (PLA)`; without effects the line is as before.
- [ ] Implement. The chips copy `MaterialChips` and stand between the values and `RulePreview`; the
  preview sends `effects`. In `RowColour` the filter of rules that say nothing also looks at `effects`.
- [ ] `pnpm i18n:extract`, translate, run the tests and the web typecheck; commit
  `feat(web): choose effects in colour rules`.

### Task 5: The Effects section and spool labels

**Files:**
- Create: `packages/web/src/features/production/EffectsSection.tsx`
- Modify: `FilamentsView.tsx` (section list, `NameItDialog`), the route that names its sections,
  `features/spools/spoolLabel.ts`, the pages that write a colour name themselves (`SpoolCard.tsx`,
  `StartDialog.tsx`, `PauseChange.tsx`, `SpoolHistory.tsx`)
- Test: `features/production/Catalog.test.tsx`, `features/spools/SpoolLabel.test.tsx`

**Interfaces:**
- Consumes: Task 3's routes, `filamentEffectsQuery`, `useEffectName`.

- [ ] Test: the section lists the effects with their filaments; adding, renaming and deleting work; a
  delete refused with `in_use` shows the reason; linking a filament that has another effect moves it; unlinking
  one sends `effectId: null`.
- [ ] Test: a built-in effect whose dialog is saved with its shown name unchanged keeps `name` null, as
  `QueueDialog.tsx` does for queues the farm made.
- [ ] Test: **Name it** with a colour and an effect sends both; with the effect left alone it sends the
  colour only.
- [ ] Test: a label titled by colour name shows `PLA, Orange · Glow`; one titled by the filament's name is
  unchanged.
- [ ] Implement, translate, check the page at phone and computer widths; commit
  `feat(web): effects on the filaments page and spool labels`.

### Task 6: Effect suggestions without the AI

**Files:**
- Create: `packages/core/src/production/effect-suggestions.ts` and its test
- Modify: `packages/core/src/production/colour-suggestions.ts` (export `wordIn`),
  `packages/api/src/routes/colour-suggestions.ts` and its test, the generated SDK

**Interfaces:**
- Produces:

```ts
export type EffectSignal =
  | { source: 'word'; effectId: string; word: string }
  | { source: 'ai'; effectId: string }
  | { source: 'ai'; newEffect: string };
export interface AiEffectPick { filamentId: string; effect: string; isNew: boolean }
export interface EffectSuggestion {
  suggestion: { effectId: string } | { newEffect: string };
  signals: EffectSignal[];
  certain: boolean;
}
export function suggestEffects(input: {
  effects: readonly FilamentEffect[];
  marks: EffectMarks;
  filaments: ReadonlyMap<string, SpoolmanFilament>;
  ai: readonly AiEffectPick[] | null;
}): { byFilament: Map<string, EffectSuggestion>; newEffects: { key: string; name: string }[] };
```

- The route's answer: `rows` and `withoutSuggestion` get `effect: EffectSuggestion | null`; a new list
  `coloured` holds `{ filamentId, effect, ticked }` for filaments with a colour name; `newEffects` stands
  beside `newColours`. `ticked` in all three follows "Which rows are ticked" in the spec.
- Links take `effectId` (an id, or null for ordinary) or `newEffect`, each with or without a colour; the
  body takes `newEffects: { key, name }[]`. An absent `effectId` leaves the mark alone.

- [ ] Test (core): `Tabby Glow Orange` gets glow, certain; `Whiskers Silk Magic Red-Blue` gets silk, the
  first word, not certain; `Kitten Matterhorn Grey` gets nothing; `Whiskers дерев’яний` with a curly
  apostrophe gets wood; a filament marked ordinary gets nothing.
- [ ] Test (core), with AI picks: the same effect as the word keeps it certain; another effect makes it
  not certain and keeps both signals; the AI alone is not certain; `Photochromic` marked new makes one
  new effect for two filaments; an unknown effect not marked new is dropped; `СВІТНИЙ` marked new counts
  as glow.
- [ ] Test (api): a certain colour with a glow word is ticked; with two effect words it is not; a filament
  with no colour suggestion and a glow word is in `withoutSuggestion`, ticked; one with a colour name and
  a matte word is in `coloured`, and is gone after its link with `effectId: null`.
- [ ] Test (api): a link with a colour and an effect sets both; when the colour is refused with
  `mixed_combination`, the filament stays not marked; a deleted effect fails its own link with
  `not_found` while another link applies; a new effect without `catalog.manage` fails with `forbidden`;
  two links with one new effect create it once.
- [ ] Implement, `pnpm api:generate`, run the tests; commit `feat: suggest effects for filaments`.

### Task 7: The AI names effects

**Files:**
- Modify: `packages/core/src/production/colour-prompt.ts` and its test,
  `packages/api/src/routes/colour-suggestions.ts` (`AskColourAi`), the `colourAi` function that
  `packages/api/src/app.ts` passes to it, `packages/web/src/features/settings/AiConnections.tsx` and its
  test

**Interfaces:**
- Consumes: `AiEffectPick`.
- Produces: `colourPrompt(colours, effects, filaments, knownColours, language)`, where
  `knownColours: ReadonlyMap<string, string>` gives a filament's colour name;
  `parseColourAnswer(text, ids): { colours: AiColourPick[]; effects: AiEffectPick[] }`; `askForColours`
  takes the same input and returns that pair with `unchecked: number`, the filaments with a colour name
  whose requests failed. The route passes it on as `ai.unchecked`.

- [ ] Test: the prompt lists each effect with its other names; the line of a filament with a colour name
  says its colour is known and only the effect is asked; it still says that a finish does not change the
  colour; it names pastel, glossy, ordinary and series names as no effects.
- [ ] Test: `{"id":"1","colour":null,"effect":"Glow","newEffect":false}` gives an effect pick and no
  colour pick; an answer without `effect`, as an old prompt gave, still gives its colours.
- [ ] Test: with 50 filaments without a colour name and 60 with one, the first two requests hold the 50. A
  failing request about filaments with a colour name keeps every other answer and gives `unchecked: 40`;
  a failing one about the first 50 throws, as today. The 60 second limit during the second kind keeps the
  first kind's answers.
- [ ] Test (web): the opt-in text names the effects and the filaments without a colour name or an effect
  mark.
- [ ] Implement; the route sends the filaments that lack a colour name or a mark.
- [ ] Rerun the owner's data as the colour suggestions spec describes ("What the AI is asked"), compare
  the colour links with its table, and read every effect the model named. Data and results stay in
  `.local-data/notes/llm-colours/`; the PR says only how many were right.
- [ ] Commit `feat: the AI connection names effects too`.

### Task 8: The dialog

**Files:**
- Modify: `packages/web/src/features/production/ColourSuggestionsDialog.tsx`, `FilamentsView.tsx`,
  `EffectsSection.tsx`
- Create: `packages/web/src/features/production/SuggestionEffect.tsx` (the effect part of a row)
- Test: `packages/web/src/features/production/ColourSuggestions.test.tsx`

**Interfaces:**
- Consumes: the route's answer of Task 6.
- Produces: `RowChoice` gets `effect: string | null` (an effect id, `ordinary`, `new:` and a key; null
  while nothing is chosen).

- [ ] Test: a row with an effect shows its select, a row without one shows **+ Effect**; pressing it opens
  the select with nothing chosen, and applying the row then sends no effect.
- [ ] Test: the group "The colour is set, an effect is possible" shows the colour as text; choosing
  Ordinary and applying sends `effectId: null`.
- [ ] Test: a new effect can be renamed in its row and the other row keeps the old name; two rows with one
  name send one new effect.
- [ ] Test: a row with an effect and no colour can be ticked and sends the effect only.
- [ ] Test: the AI's answer updates untouched rows and leaves a row whose effect a person changed.
- [ ] Test: the button **Suggest colours and effects** is there although every filament has a colour name,
  and opens the same dialog from the Effects section; with nothing to suggest the dialog says so.
- [ ] Test: with `ai.unchecked: 40` the dialog says that the AI did not check 40 filaments for effects.
- [ ] Implement as the spec's sketch and the approved mockup B; on a phone the effect goes under the
  colour. Run the style guide's Review section on the rendered dialog in both widths and both themes.
- [ ] `pnpm i18n:extract`, translate, run the tests; commit `feat(web): effects in the suggestions dialog`.

### Task 9: Documentation and handover

**Files:**
- Modify: in `docs/user/en` and `docs/user/uk`: `getting-started/spoolman.md`,
  `getting-started/ai-connections.md`, `daily-work/orders.md`, `daily-work/queues.md`,
  `daily-work/spools.md`; `docs/architecture.md` (glossary: effect, ефект); the shots of the Filaments
  page, the dialog, the order form and the row dialog
- Move: this plan to `docs/superpowers/plans/done/`

- [ ] Write the English pages, then the Ukrainian ones; stamp them with `pnpm docs:user --stamp`.
- [ ] Retake the shots with `pnpm docs:screenshots --only <shot>`; `pnpm docs:user --check` passes.
- [ ] In the running app against the simulator: mark a loaded spool's filament matte, give a row an effect
  rule for glow, and see the scheduler pass the row over; switch the rule to any effect and see it start.
- [ ] Rebase on `main`, set the migration number, run the full `pnpm check` once and open the PR.
