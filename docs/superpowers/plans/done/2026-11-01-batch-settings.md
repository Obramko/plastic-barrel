# Resolving several settings at once: design and plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Core can resolve a list of settings for one context in a single walk over the levels, and the
two functions that resolve many settings at once use it. Every resolved value and its level stay
exactly as they are today.

**Architecture:** One new pure function in `packages/core/src/settings.ts`, used by
`resolvePrinterSettings` and by `resolveLightSettings` in `packages/core/src/light/settings.ts`. No
database, API or web change. Design and plan share this file because the task is small (contributor
agent workflow design, "What can become an issue").

**Tech Stack:** TypeScript, Vitest.

**Spec:** this file. Background: backlog item 12.4aq in
`docs/superpowers/specs/2026-10-25-farm-manager-design.md`, and ADR 0013 for the levels.

**Checked against main at:** `48759fc`

## Global Constraints

- Write the failing test first.
- Behaviour stays identical. The existing tests in `packages/core/src/settings.test.ts` and
  `packages/core/src/light/settings.test.ts` pass unchanged; do not edit them.
- `resolveSetting` keeps its signature and its body. It is the reference the new tests compare against.
- `Date.now()` and `new Date()` are rejected in package sources (Biome plugin
  `tools/biome/no-direct-time.grit`). Nothing here needs the time.
- Touch only the four files under "Scope". Anything else is a question in the issue first.
- Examples use cats and cat toys. No Russian. Commits end with the `Co-Authored-By` trailer
  (`AGENTS.md`).

## Scope

- `packages/core/src/settings.ts`
- `packages/core/src/settings.test.ts`
- `packages/core/src/light/settings.ts`
- `packages/core/src/light/settings.test.ts`

## What happens today

`resolveSetting(definition, values, context)` (`packages/core/src/settings.ts`, line 847 at `48759fc`)
walks the eight levels from the most specific (`user`) to `farm`. For each level it checks the
setting's scopes, looks up the context's target id and then the stored value. The first value found
wins, else the default, reported as `farm`.

`values` is already in memory when it is called. Nothing in the walk reads the database:

- `SettingsRepository.valuesFor` (`packages/db/src/settings.ts`) loads every level a context reaches
  with one query on `setting_values`, plus one on `farm_settings`.
- `SettingsRepository.printerOverrides` loads the model, profile and printer values of all printers
  in one query. The farm runtime keeps them on each printer entry.

The callers that resolve many keys:

| Caller | Keys | How often |
|---|---|---|
| `resolvePrinterSettings` (`packages/core/src/settings.ts`) | all 28 printer settings | `FarmRuntime.#settings(entry)` in `packages/core/src/farm.ts`: on each printer snapshot (health limits), each published view (cooling time), bed check decisions and the offline check |
| `resolveLightSettings` (`packages/core/src/light/settings.ts`) | 7 light settings | each camera light lease and renewal, after a `valuesFor` query |
| `answer` in `packages/api/src/routes/setting-overrides.ts` | the keys of one level | one settings page request, after a `valuesFor` query |

The other places the backlog item names do not call `resolveSetting`:

- `effectiveSettings` layers the farm and one person over all keys in one loop (`layered`). It has two
  levels and no context, so there is nothing to batch.
- The scheduler's input (`packages/api/src/scheduler-input.ts`) calls `effectiveSettings` once per
  stored read, which it keeps for up to 15 minutes, and reads farm values only. Nothing to batch.

## What the batch form saves

No database query. It saves in-memory work only. Measured at `48759fc` on Node 24 with a throwaway
script, after warm-up:

- `resolvePrinterSettings` with a few overrides: about 23 to 35 microseconds a call;
- the same 28 keys through a single walk (build the reachable layers once, then pick the first layer in
  each key's scopes): about 9 to 15 microseconds, with identical output.

So it roughly halves a cost that is already small. A printer snapshot resolves the printer settings two
or three times, so a farm of 20 printers that each report once a second spends under 2 ms a second
today and under 1 ms after. The light settings (7 keys, about 4 microseconds) sit behind a database
query that costs far more. The settings route is one request per page view.

This is a tidy-up with a small gain, worth doing as a first issue. It is not a performance fix.

## Design

### `resolveSettings`

Add to `packages/core/src/settings.ts`, after `resolveSetting`:

```ts
/** A value that applies in a context, and the level it came from, as `resolveSetting` gives it. */
export type ResolvedSettings<K extends SettingKey> = {
  [P in K]: { value: Settings[P]; from: SettingScope };
};

/**
 * What `resolveSetting` gives for each of `keys` in `context`, from one walk over the levels: the
 * levels the context reaches are looked up once, then each key takes the first of them its scopes
 * name that holds a value, else its default, reported as `farm`.
 */
export function resolveSettings<K extends SettingKey>(
  keys: readonly K[],
  values: SettingValues,
  context: SettingContext,
): ResolvedSettings<K>;
```

- It takes keys, not definitions, and reads each definition from `SETTINGS` **[default]**. Every
  production caller resolves registry settings. The single-key form keeps taking a definition, which its
  tests use to try chains that no registry setting has.
- The walk: for each level in `SPECIFICITY`, take the target (`FARM_TARGET` for `farm`, else
  `context[level]`), skip the level when the target is missing or `values[level]?.[target]` is
  `undefined`, and keep the rest as an ordered list of `{ level, stored }`. Then for each key, the
  first entry whose level is in the key's scopes and whose `stored[key]` is not `undefined` gives
  `{ value, from: level }`; none gives `{ value: SETTINGS[key].default, from: 'farm' }`.
- An empty list of keys gives `{}`. A key listed twice appears once.
- `resolveSetting` stays as it is **[default]**. Two short implementations of one rule are fine here
  because the tests compare them on every level.

### Callers

- `resolvePrinterSettings` builds the same `values` and `context` as now and returns
  `resolveSettings(PRINTER_SETTING_KEYS, values, context)`, cast to `ResolvedPrinterSettings` as now.
- `resolveLightSettings` resolves its seven keys with one `resolveSettings` call and builds the same
  `ResolvedLightSettings` from it. Keep the key list as a local constant in
  `packages/core/src/light/settings.ts`; do not export it.
- `answer` in `packages/api/src/routes/setting-overrides.ts` stays on `resolveSetting` **[default]**: it
  runs once per request after a database query, and changing it would widen the scope to the api
  package for no measurable gain.

## Tasks

### Task 1: `resolveSettings` with equivalence tests

**Delegate:** sonnet — a short pure function, but the tests must cover every level and context shape.

**Files:**
- Modify: `packages/core/src/settings.ts`
- Test: `packages/core/src/settings.test.ts`

- [ ] **Step 1:** Add `resolveSettings` to the import list of `packages/core/src/settings.test.ts`,
  along with `settingDefinition`, `SettingScope`, `SettingContext` and `SettingValues` if not yet
  imported. Add a `describe('resolveSettings', ...)` block after `describe('resolveSetting', ...)` with
  these tests:

  - `it('gives what resolveSetting gives, for every key and every set of levels the context reaches')`.
    Build a fixture where every level holds a value for every key it may hold:

    ```ts
    const TARGETS = {
      location: 'cattery',
      place: 'cat-tree',
      printer: 'luna',
      model: 'kitten',
      profile: 'kitten-fine',
      order: 'laser-mouse',
      user: 'whiskers',
    } as const satisfies Record<Exclude<SettingScope, 'farm'>, string>;

    /** A stored value per level: each level holds every key its scopes allow, marked by level. */
    function storedAt(level: SettingScope, keep: (key: SettingKey) => boolean): SettingValues {
      const stored = Object.fromEntries(
        SETTING_KEYS.filter((key) => SETTINGS[key].scopes.includes(level) && keep(key)).map(
          (key) => [key, `${level}:${key}`],
        ),
      ) as Partial<Settings>;
      const target = level === 'farm' ? FARM_TARGET : TARGETS[level];
      return { [level]: { [target]: stored } };
    }
    ```

    Merge `storedAt(level, () => true)` for every level into one `values`. For each of the 128 subsets
    of the seven non-farm levels, build a context with those levels' targets and expect
    `resolveSettings(SETTING_KEYS, values, context)` to equal
    `Object.fromEntries(SETTING_KEYS.map((key) => [key, resolveSetting(settingDefinition(key), values, context)]))`.
    The marker strings are not valid setting values; that is fine, since neither function validates.

  - `it('falls through a level that holds nothing for a key, as resolveSetting does')`. The same check
    with a sparse fixture. Number the levels in the test as
    `['user', 'order', 'printer', 'profile', 'model', 'place', 'location', 'farm']` (the order of
    `SPECIFICITY`, which is not exported). Level number `i` keeps a key only when the key's index in
    `SETTING_KEYS` plus `i` is even, so every key skips some levels. All 128 contexts again.

  - `it('skips a level whose target holds no values')`. A context that names `printer: 'tom'` and
    `user: 'felix'`, ids that `values` does not have, with the full fixture. Expect the same result as
    `resolveSetting` key by key, and spot-check one key: `coolingMin` comes `from: 'profile'` when the
    context also names the profile.

  - `it('takes the defaults, from the farm, when nothing is stored')`. `resolveSettings(SETTING_KEYS, {}, {})`
    equals `Object.fromEntries(SETTING_KEYS.map((key) => [key, { value: SETTINGS[key].default, from: 'farm' }]))`.

  - `it('resolves only the keys it is given')`. `resolveSettings([], values, {})` is `{}`, and
    `Object.keys(resolveSettings(['coolingMin', 'lightColour'], values, {}))` is
    `['coolingMin', 'lightColour']`.

  - `it('types each value by its key')`. With `expectTypeOf`:
    `resolveSettings(['coolingMin', 'lightControl'], {}, {})` is
    `{ coolingMin: { value: number; from: SettingScope }; lightControl: { value: 'together' | 'manager' | 'enforced'; from: SettingScope } }`.

- [ ] **Step 2:** Run `pnpm exec vitest run packages/core/src/settings.test.ts -t "resolveSettings"`.
  Expected: the file fails to load or every new test fails, because `resolveSettings` is not exported.
- [ ] **Step 3:** Add `ResolvedSettings` and `resolveSettings` to `packages/core/src/settings.ts` as in
  "Design". It is exported from `@plastic-barrel/core` through the existing `export * from './settings.ts'`.
- [ ] **Step 4:** Run `pnpm exec vitest run packages/core/src/settings.test.ts`. Expected: every test
  passes, the old ones included, and the new block takes well under a second.
- [ ] **Step 5:** Run `pnpm --filter @plastic-barrel/core typecheck` and `pnpm lint`. Expected: no
  errors.
- [ ] **Step 6:** Commit: `feat(core): resolve several settings in one walk over the levels`.

### Task 2: Printer and light settings through the batch form

**Delegate:** haiku — two mechanical rewrites behind tests that already pin the output.

**Files:**
- Modify: `packages/core/src/settings.ts`, `packages/core/src/light/settings.ts`
- Test: `packages/core/src/settings.test.ts`, `packages/core/src/light/settings.test.ts`

- [ ] **Step 1:** In `describe('resolvePrinterSettings', ...)` add
  `it('gives what resolveSetting gives for each printer setting')`. Overrides hold a value for every
  printer setting at every level, from `PRINTER_SETTING_KEYS` and each key's scopes, with the sparse rule
  of Task 1 for a second case. Expect `resolvePrinterSettings(farm, overrides)` to equal, key by key,
  `resolveSetting(settingDefinition(key), values, { model: 'model', profile: 'profile', printer: 'printer' })`
  over the same values laid out as `resolvePrinterSettings` lays them out.
- [ ] **Step 2:** In `packages/core/src/light/settings.test.ts`, inside `describe('resolveLightSettings', ...)`,
  add `it('gives the same values as resolving each light setting alone, with and without a person')`.
  Store a different valid value for each light setting at farm, model, profile, printer and user, for
  example `lightColour` `#ffaa00` at the model and `#00aaff` for the person, `lightIdleMin` 0 at the
  printer. For the contexts `PRINTER` and `{ ...PRINTER, user: 'whiskers' }`, expect each field of
  `resolveLightSettings` to match what `resolveSetting` gives for its key, converted the way
  `resolveLightSettings` converts it.
- [ ] **Step 3:** Run
  `pnpm exec vitest run packages/core/src/settings.test.ts packages/core/src/light/settings.test.ts`.
  Expected: the new tests pass already. They guard the rewrite; they are not expected to fail first,
  since behaviour does not change. Say so in the pull request.
- [ ] **Step 4:** Rewrite `resolvePrinterSettings` and `resolveLightSettings` as in "Design". Remove
  imports that become unused.
- [ ] **Step 5:** Run the same command as Step 3, then
  `pnpm exec vitest run packages/core/src/farm.test.ts packages/core/src/light`. Expected: every test
  passes.
- [ ] **Step 6:** Measure with a throwaway script outside the repository (do not commit it): call
  `resolvePrinterSettings` 100 000 times after a warm-up, on `main` and on the branch. Put both numbers
  in the pull request. Expected: the branch is faster or the same; slower is a finding to report.
- [ ] **Step 7:** Run `pnpm check`. Expected: it passes.
- [ ] **Step 8:** Commit: `refactor(core): resolve printer and light settings in one walk`.

## Review Focus

- A level reached by the context but holding `undefined` for a key must fall through to the next
  level, as in `resolveSetting`. A falsy value such as `0` or `''` must not fall through.
- The `from` of a default is `farm`, also for a setting with no `farm` scope (`displaySortComputer`).
- `user` sits above `printer` in `SPECIFICITY`; the light settings depend on it.
- No caller outside the scope changed, and `resolveSetting` is byte for byte the same.

## Rulings

The owner confirmed every **[default]** in this file on 2026-11-01.

The pull request adds its own rulings here, each with a link to the owner's comment when it records a
decision.

Decided while building issue #84, without the owner (the owner reviews them in the pull request):

- `resolvePrinterSettings` calls `resolveSettings` twice, not once. Since this plan was written,
  `main` resolves a printer setting whose scale has a place without the location level, and every
  other printer setting with it. One context cannot give both, so the keys are split into two
  module-level lists by that rule and each list gets its own walk. The result object lists the
  keys in that split order instead of the order of `PRINTER_SETTING_KEYS`; every caller reads it by
  key.
- The guard test of Task 2 for `resolvePrinterSettings` lays the values out as `main` does now: it
  stores the location's values and compares against `resolveSetting` with the location in the
  context for the settings without a place.
- `resolveSettings` has one extra test beyond Task 1: a stored `0` and a stored empty text win over
  the farm's value, for the first point of "Review Focus".
