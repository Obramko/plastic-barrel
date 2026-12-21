# Colour suggestions implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A **Suggest colours** button on the named colours page that proposes a named colour for every
Spoolman filament without one, from a built-in matcher and, when the farm has one, an AI connection.

**Architecture:** Stage A ships the built-in matcher end to end: `other_names` on named colours, a pure
matcher in core, two capability routes and the dialog. Stage B adds general AI connections: a
`TextModel` port in core, a new `adapter-ai` package with the providers, two tables, settings routes and
the **AI** section, and then plugs the AI signal into the same suggestion route and dialog.

**Tech Stack:** TypeScript on Node 24, Kysely and PostgreSQL, Fastify with TypeBox, React with
react-aria-components, TanStack Query and Lingui, vitest.

**Spec:** `docs/superpowers/specs/2026-12-21-colour-suggestions-design.md`

## Global constraints

- Hex signal threshold: CIEDE2000 distance 10 or less. AI: batches of at most 40 filaments, at most 4 at
  a time, one 60 s limit for the whole AI part, no retries.
- Tie order: word, then AI, then hex. A row is ticked when two signals name the same existing colour.
  A new colour is never ticked.
- Nothing leaves the farm while the use is **Not used**. Keys never appear in an API answer or a log.
- Every new table and column gets `describeTable`; run `pnpm docs:schema` after a migration.
- Take the next free migration number when the branch is rebased before the PR is merged.
- UI follows `docs/design/style-guide.md`; strings go through Lingui, Ukrainian catalog on «ви».
- Cat-toy examples only in tests, fixtures and docs.
- Tests: run the touched package's tests and typecheck while working; one full `pnpm check` at the end.

## Review focus

1. A filament whose name holds the words of two colours ("Black and Red Tabby"): the nearer by hex
   wins, and no word signal when neither can be measured. Pinned in Task 2.
2. Two people apply at once, or a colour was deleted after the dialog opened: each link fails on its
   own with a reason, the rest apply. Pinned in Task 3.
3. The AI answers with a colour name in another case or with spaces ("  чорний "): it counts as the
   existing colour; "Чорна" does not. Pinned in Task 6.
4. A provider answers 429, HTML or a body cut off by the 60 s limit: the suggestions still come from the
   built-in matcher with a reason. Pinned in Task 9.
5. A connection is deleted while a use picks it: the use falls back to **Not used** and no request goes
   out. Pinned in Task 8.

---

## Stage A: the built-in matcher

### Task 1: Other names on named colours

**Files:**
- Create: `packages/db/src/migrations/0155-colour-other-names.ts`
- Modify: `packages/db/src/migrations.ts`, `packages/db/src/database.ts` (`NamedColoursTable`),
  `packages/core/src/production/model.ts` (`NamedColour`), `packages/db/src/colours.ts`,
  `packages/api/src/routes/colours.ts`, `docs/schema.md`
- Test: `packages/db/src/colours.test.ts`, `packages/api/src/routes/colours.test.ts`

**Interfaces:**
- Produces: `NamedColour.otherNames: string[]`; `NewNamedColour.otherNames?: string[]`; API
  `NamedColourSchema.otherNames`, POST and PATCH bodies take `otherNames`.

- [ ] Test (db): `createNamed({ name: 'Black', hex: null, otherNames: [' чорний ', '', 'Чорний'] })`
  stores `['чорний']` (trimmed, empty dropped, duplicates without regard to case dropped).
- [ ] Test (db): with *Black* holding `чорний`, `createNamed({ name: 'Чорний' })` and
  `renameNamed(orange.id, { otherNames: ['BLACK'] })` both throw `CatalogRuleError` with code
  `name_taken`; renaming *Black* to keep its own `чорний` succeeds.
- [ ] Test (api): `PATCH /api/named-colours/:id { otherNames: ['помаранчевий'] }` answers 200 with
  `otherNames`; a taken word answers 409 `name_taken`.
- [ ] Migration: `alter table named_colours add column other_names text[] not null default '{}'`;
  describe it ("Other words that mean exactly this colour, such as translations; colour suggestions
  match them in filament names") and change the `hex` description to say suggestions measure it.
- [ ] Repository: the word check runs inside the insert or update transaction with
  `select … for update` on `named_colours`, comparing `lower(name)` and `lower(unnest(other_names))`.
- [ ] Run `pnpm exec vitest run packages/db/src/colours.test.ts packages/api/src/routes/colours.test.ts`
  and `pnpm docs:schema`; commit `feat: other names for named colours`.

### Task 2: The matcher in core

**Files:**
- Create: `packages/core/src/production/colour-suggestions.ts` and its test
- Modify: `packages/core/src/index.ts` (export)

**Interfaces:**
- Produces:

```ts
export type SuggestionSignal =
  | { source: 'word'; colourId: string; word: string }
  | { source: 'hex'; colourId: string }
  | { source: 'ai'; colourId: string }
  | { source: 'ai'; newColour: string }; // key of a new colour
export interface AiColourPick { filamentId: string; colour: string; newHex: string | null; isNew: boolean }
export interface ColourSuggestionRow {
  filamentId: string;
  suggestion: { colourId: string } | { newColour: string };
  signals: SuggestionSignal[];
  ticked: boolean;
  /** Named colours the filament may join under R21. */
  allowedColourIds: string[];
}
export interface NewColourSuggestion { key: string; name: string; hex: string | null; filamentIds: string[] }
export interface ColourSuggestions { rows: ColourSuggestionRow[]; newColours: NewColourSuggestion[]; withoutSuggestion: number }
export const HEX_SIGNAL_DISTANCE = 10;
export function suggestColours(input: {
  colours: readonly NamedColour[];            // with otherNames and filamentIds
  filaments: ReadonlyMap<string, SpoolmanFilament>; // the whole Spoolman list
  ai: readonly AiColourPick[] | null;
}): ColourSuggestions
```

- [ ] Tests, one each, with cat-toy filaments: whole-word match without regard to case ("Whiskers
  BLACK" → Black, "Blackberry Wand" → nothing); a phrase name ("Light Blue"); other names match
  ("Котик чорний" → Black via `чорний`); two word matches decided by hex; hex at distance 9.9 gives a
  signal and 10.1 does not; the distance uses linked one-colour filaments (`#000000` colour with a
  `#1a1a1a` filament catches `#1c1c1c`); a filament with `colourHex` null gets no hex signal; a
  multi-colour filament only gets candidates with its combination and a hex signal when one exists;
  `allowedColourIds` follows R21 (empty colours allowed for everyone); ticked needs two signals; tie
  order word > AI > hex; AI pick of an unknown name with `isNew: false` is ignored; AI new colours
  grouped by name without regard to case; an AI new colour named like an existing other name counts as
  that colour; AI new is suggested only when no existing colour has a signal; filaments already linked
  are skipped; `withoutSuggestion` counts the rest.
- [ ] Implement: words compare with `toLocaleLowerCase()`, whole word by
  `(?<![\p{L}\p{N}])…(?![\p{L}\p{N}])` with flags `iu` on the escaped phrase; distances by
  `deltaE2000`. AI names compare trimmed and without regard to case against name and other names.
- [ ] Run `pnpm exec vitest run packages/core/src/production/colour-suggestions.test.ts`; commit
  `feat(core): suggest named colours for filaments`.

### Task 3: Suggestion and apply routes

**Files:**
- Create: `packages/api/src/routes/colour-suggestions.ts` and its test
- Modify: `packages/api/src/app.ts`, `packages/sdk/openapi.json` (generated)

**Interfaces:**
- Consumes: `suggestColours` (Task 2), `ColourRepository.createNamed/linkFilament`.
- Produces:
  - `POST /api/filaments/colour-suggestions` body `{ ai: boolean }`, permission `filaments.map`;
    200 `{ rows, newColours, withoutSuggestion, ai: { state: 'not_used' | 'answered' | 'failed',
    connection: string | null, reason: string | null } }`; 503 `spoolman_unreachable`. Stage A always
    answers `ai.state: 'not_used'`.
  - `POST /api/filaments/colour-links` body `{ newColours: [{ key, name, hex }], links: [{ filamentId,
    colourId? , newColour? }] }`, permission `filaments.map`; 200 `{ results: [{ filamentId, ok,
    colourId, code, error }], colours: NamedColour[] }`.

- [ ] Tests: suggestions for the cat-toy fixture; 403 without `filaments.map`; apply links two
  filaments and refuses a third with `mixed_combination`; a new colour is created once for two links;
  without `catalog.manage` the new colour's links fail with `forbidden` and the rest apply; a colour
  deleted meanwhile fails with `not_found`; a taken new name fails with `name_taken`.
- [ ] Implement; one `CatalogRuleError` per link becomes `{ ok: false, code, error }`.
- [ ] Run the route test, `pnpm --filter @plastic-barrel/api typecheck`, `pnpm api:generate`; commit
  `feat(api): suggest and apply filament colours`.

### Task 4: The button, the dialog and the other names field

**Files:**
- Create: `packages/web/src/features/production/ColourSuggestionsDialog.tsx` and its test
- Modify: `packages/web/src/features/production/FilamentsView.tsx`, `queries.ts`, locale catalogs

**Interfaces:**
- Consumes: the two routes of Task 3; `SpoolLabel` from `features/spools` for the two-line label.

- [ ] Tests (Testing Library with the API mocked): the button shows for `filaments.map` and only when
  some filament lacks a colour; rows show signals and "hex says: Khaki"; ticked rows count in
  **Apply selected (N)**; changing the list ticks the row; NEW entries are disabled without
  `catalog.manage`; renaming a new colour renames it in every row; a failed link stays with its reason.
- [ ] The colour dialog gets **Other names** (a comma separated text field with the help text from the
  spec) under **Colour**.
- [ ] `pnpm i18n:extract`, Ukrainian messages; render it and run the style guide's Review section.
- [ ] Run the web tests of the files; commit `feat(web): suggest colours for filaments`.

## Stage B: AI connections

### Task 5: The text model port and the colour prompt

**Files:**
- Create: `packages/core/src/ai/text-model.ts`, `packages/core/src/ai/uses.ts`,
  `packages/core/src/production/colour-prompt.ts` and tests
- Modify: `packages/core/src/index.ts`, `packages/core/src/production/spoolman.ts` and
  `packages/api/src/spoolman-client.ts` (a translucent filament keeps its hex for the prompt)

**Interfaces:**
- Produces:

```ts
export interface TextPrompt { system: string; user: string }
export interface TextModel { complete(prompt: TextPrompt, options: { json: boolean; signal: AbortSignal }): Promise<string> }
export type TextModelFailure = 'timeout' | 'rate_limited' | 'refused' | 'unreachable' | 'bad_answer';
export class TextModelError extends Error { readonly failure: TextModelFailure }
export const AI_USES: readonly { id: 'colour_suggestions'; needs: readonly ('text' | 'images')[] }[];
export const COLOUR_BATCH_SIZE = 40; export const COLOUR_BATCHES_AT_ONCE = 4; export const AI_LIMIT_MS = 60_000;
export function colourPrompt(colours: readonly NamedColour[], filaments: readonly SpoolmanFilament[]): { prompt: TextPrompt; filamentIds: string[] };
export function parseColourAnswer(text: string, filamentIds: readonly string[]): AiColourPick[]; // throws TextModelError('bad_answer')
export function askForColours(model: TextModel, colours, filaments, signal: AbortSignal): Promise<AiColourPick[]>;
```

- `SpoolmanFilament.translucentHex?: string | null`: `#rrggbb` of a Spoolman hex with an alpha part,
  whose `colourHex` stays null.
- [ ] Tests: the prompt holds no comment, no spool and no filament id (only 1..n); the answer parser
  takes a fenced block, drops unknown numbers, rejects non-JSON; `askForColours` splits 95 filaments
  into 40, 40 and 15 with at most 4 at once and passes the abort signal on.
- [ ] Commit `feat(core): a text model port and the colour prompt`.

### Task 6: The `adapter-ai` package

**Files:**
- Create: `packages/adapter-ai/{package.json,tsconfig.json}`, `src/index.ts`, `src/presets.ts`,
  `src/openai-compatible.ts`, `src/anthropic.ts`, `src/connect.ts` and tests

**Interfaces:**
- Produces:

```ts
export type AiKind = 'openai' | 'anthropic';
export interface AiPreset { id: string; label: string; kind: AiKind; baseUrl: string | null; keyUrl: string | null;
  needsKey: boolean; editableAddress: boolean; trainingWarning: boolean; checkedModels: string[] }
export const AI_PRESETS: readonly AiPreset[];
export interface AiConnectionConfig { kind: AiKind; baseUrl: string; model: string; key: string | null }
export function textModelFor(config: AiConnectionConfig, fetchFn?: typeof fetch): TextModel;
export function listModels(config: Omit<AiConnectionConfig, 'model'>, signal: AbortSignal, fetchFn?: typeof fetch): Promise<{ id: string; acceptsImages: boolean | null }[]>;
export function checkConnection(config: AiConnectionConfig, signal: AbortSignal, fetchFn?: typeof fetch): Promise<{ ms: number }>;
```

- [ ] Check each preset's base address and key page against the provider's documentation (context7 or
  the provider's docs page) and fix the list.
- [ ] Sign in with ChatGPT: find out whether a farm server on another machine can complete the sign-in
  under OpenAI's terms. If not, leave the preset out and say so in the pull request.
- [ ] Tests with a fake `fetch`: bearer key or none; `x-api-key` and `anthropic-version`; JSON mode
  (`response_format: { type: 'json_object' }` for OpenAI-compatible); 429 → `rate_limited`, 401/403 →
  `refused`, network error → `unreachable`, abort → `timeout`; an error message never contains the key.
- [ ] Commit `feat(adapter-ai): AI providers behind the text model port`.

### Task 7: Connection storage

**Files:**
- Create: `packages/db/src/migrations/0156-ai-connections.ts`, `packages/db/src/ai-connections.ts` and
  its test
- Modify: `migrations.ts`, `database.ts`, `secrets.ts` (`ENCRYPTED_COLUMNS`), `index.ts`,
  `docs/schema.md`; the backup table list if it has one

**Interfaces:**
- Produces: `AiConnectionRepository` with `list(): AiConnection[]` (no key, `hasKey: boolean`),
  `create`, `update`, `remove`, `config(id): AiConnectionConfig | null` (decrypted key),
  `markChecked(id, at)`, `uses(): Map<string, string>`, `setUse(use, connectionId | null)`,
  `connectionFor(use): (AiConnection & { config }) | null`.
- Tables: `ai_connections (id, name, preset, kind, base_url, model, accepts_images, key_encrypted,
  checked_at, created_at)`, `ai_uses (use primary key, connection_id references ai_connections on
  delete cascade)`.
- [ ] Tests: the key is stored encrypted and never in `list()`; removing a connection empties its uses;
  `setUse` refuses a connection without images for a use that needs them.
- [ ] Commit `feat(db): store AI connections and their uses`.

### Task 8: Settings routes and the AI signal

**Files:**
- Create: `packages/api/src/routes/ai-connections.ts` and its test
- Modify: `routes/colour-suggestions.ts`, `app.ts`, `main.ts`, `packages/sdk/openapi.json`

**Interfaces:**
- Produces (all `settings.manage`): `GET /api/settings/ai-presets`;
  `GET|POST /api/settings/ai-connections`; `PATCH|DELETE /api/settings/ai-connections/:id`;
  `POST /api/settings/ai-connections/:id/check`; `POST /api/settings/ai-models` with
  `{ preset, baseUrl, key | connectionId }`; `GET /api/settings/ai-uses`;
  `PUT /api/settings/ai-uses/:use { connectionId | null }`.
- Colour suggestions with `ai: true` run `askForColours` under `AbortSignal.timeout(AI_LIMIT_MS)` joined
  with the request's close, and answer `ai.state` with the connection's name and the failure.
- [ ] Tests: no answer carries a key; with no connection for the use nothing is fetched; a fake model
  that answers 429 gives `failed` with `rate_limited` and the built-in rows; a fake that hangs is cut
  at the limit (fake clock or a short limit injected for the test).
- [ ] Commit `feat(api): AI connection settings and the AI colour signal`.

### Task 9: The AI section and the AI part of the dialog

**Files:**
- Create: `packages/web/src/features/settings/AiConnections.tsx` and its test
- Modify: `ExternalServices.tsx` (fifth section `ai`), `ColourSuggestionsDialog.tsx`, locale catalogs

- [ ] Tests: tiles for every preset; the keyless preset asks no key; **Check** shows "Works, 1.2 s" or
  the error; picking a connection for a use shows what it sends and the training warning before
  **Turn on**; deleting a picked connection names its uses.
- [ ] The dialog sends both requests at once, shows the built-in rows first, "AI is checking… N s",
  then merges the AI rows; rows the person changed keep their choice; on failure a warning with
  **Try again**; closing aborts the request.
- [ ] Render both and run the style guide's Review; commit `feat(web): AI connections and AI colour
  suggestions`.

### Task 10: User documentation

- [ ] `docs/user/{en,uk}/getting-started/spoolman.md`, "Give filaments colour names": the button, the
  dialog and other names. New `docs/user/{en,uk}/getting-started/ai-connections.md`. Link it from the
  index pages that list getting-started pages.
- [ ] Shots: the Filaments page, the dialog, the AI section (`pnpm docs:screenshots --only …`, adding
  the new shots to its list); `pnpm docs:user --stamp` for both Ukrainian pages; `pnpm docs:user
  --check`.
- [ ] Commit `docs: colour suggestions and AI connections for farm owners`.

### Task 11: Check against the real data

- [ ] Rerun the experiment's real-data set through the farm's own prompt (Kilo Solar Mini and, with a
  key, Haiku) from `.local-data/notes/llm-colours/`, and compare with the spec's table. Report the
  numbers in the pull request without names.
- [ ] Full `pnpm check`; push; mark the pull request ready.
