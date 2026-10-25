# M0 Repository Skeleton Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the docs-only repository into a working TypeScript monorepo with linting, tests, git hooks, CI, agent instructions and ADRs, so that M1 can start writing product code.

**Architecture:** A pnpm workspace with one real package, `@plastic-barrel/core`, holding the injectable clock that the spec requires for all domain code. Repository tooling lives in `tools/` as small Node scripts run directly with Node 24 type stripping. Git hooks run through lefthook; CI runs the same checks on GitHub Actions.

**Tech Stack:** Node.js 24 LTS, pnpm 12, TypeScript 7, Biome 2, vitest 5, lefthook 2, commitlint 21, gitleaks 8, GitHub Actions, Renovate.

**Spec:** `docs/superpowers/specs/2026-10-25-farm-manager-design.md` (sections 5.1.1, 7.1, 7.9, 9.5, 10.1–10.4) and `CONTRIBUTING.md` (commit and branch rules).

## Global Constraints

- Node.js 24 LTS (`v24.22.1` at the time of writing); `.nvmrc` contains `24`; `engines.node` is `>=24 <25`.
- pnpm `12.15.0`, pinned through `packageManager` in the root `package.json`.
- Versions to start from: typescript `7.0.2`, @biomejs/biome `2.6.3`, vitest `5.0.5`, lefthook `2.2.2`, @commitlint/cli and @commitlint/config-conventional `21.2.4`, @types/node `24.19.2`, gitleaks `v8.30.1`.
- GitHub Actions: actions/checkout `v7`, actions/setup-node `v7`, pnpm/action-setup `v6`, amannn/action-semantic-pull-request `v6`, gitleaks/gitleaks-action `v3`.
- Package scope `@plastic-barrel/`. All packages are `"type": "module"` and `"private": true`.
- Domain code never calls `Date.now()` or `new Date()` without arguments; time comes from an injected `Clock` (spec 5.1.1).
- Everything in the repository is in English. No real products, customers, names, handles, domains, hosts or IP addresses (spec 10.1, `AGENTS.md`). Examples use cats and cat toys.
- Commit messages follow Conventional Commits, header at most 72 characters (`CONTRIBUTING.md`).
- The executing agent does not add AI attribution lines itself (a harness rule). Branch commits stay without trailers; the owner adds `Co-Authored-By: Claude <noreply@anthropic.com>` to the squash-merge commit and opens the PR from the template (Task 9).
- Work happens on branch `chore/m0-skeleton`, created from `main`.

## Review Focus

1. A fresh clone or CI has no `.private-terms` file. The privacy check must print a notice and pass, never fail or crash. Test in Task 3.
2. A commit that deletes a private term (cleaning up a leak) must pass; only added lines are checked. Test in Task 3.
3. Private terms in Cyrillic must match regardless of case (`МУРКА` vs `мурка`). Test in Task 3 (uses a cat-themed Cyrillic stand-in, never a real term).
4. A contributor without gitleaks installed must still be able to commit; the hook prints a notice and CI runs gitleaks. Check in Task 4.
5. The owner currently has Node 22 locally. `pnpm install` on the wrong Node must stop with a clear engines error, not a cryptic failure later. Check in Task 1 (`.npmrc` with `engine-strict=true`).

---

### Task 1: Workspace foundation and the core clock

**Files:**
- Create: `.nvmrc`, `.npmrc`, `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `biome.json`, `vitest.config.ts`
- Create: `packages/core/package.json`, `packages/core/tsconfig.json`, `packages/core/src/index.ts`, `packages/core/src/clock.ts`, `packages/core/src/clock.test.ts`
- Modify: `.gitignore` (add `*.tsbuildinfo`)

**Interfaces:**
- Produces: `@plastic-barrel/core` exporting
  - `interface Clock { now(): Date }`
  - `const systemClock: Clock`
  - `class FakeClock implements Clock` with `constructor(start: Date)`, `now(): Date`, `advance(ms: number): void`, `set(at: Date): void`
- Produces root scripts used by every later task: `pnpm lint` (`biome check .`), `pnpm format` (`biome check --write .`), `pnpm typecheck` (`pnpm -r typecheck`), `pnpm test` (`vitest run`), `pnpm check` (lint, typecheck, test in that order).

- [ ] **Step 1: Create the branch**

Run: `git switch -c chore/m0-skeleton`

- [ ] **Step 2: Write root configuration**

- `.nvmrc`: `24`. `.npmrc`: `engine-strict=true`.
- `package.json`: name `plastic-barrel`, `private: true`, `type: module`, `packageManager: "pnpm@12.15.0"`, `engines: { "node": ">=24 <25" }`, the scripts above, devDependencies from Global Constraints (no lefthook or commitlint yet, they come in Task 4).
- `pnpm-workspace.yaml`: `packages: ["packages/*"]`.
- `tsconfig.base.json`: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `verbatimModuleSyntax`, `erasableSyntaxOnly`, `allowImportingTsExtensions`, `rewriteRelativeImportExtensions`, `module`/`moduleResolution` `nodenext`, `target` `es2024`, `lib` `["es2024"]`, `types` `["node"]`, `skipLibCheck`.
- `biome.json`: recommended rules, formatter with 2-space indent and line width 100, single quotes, VCS integration with `useIgnoreFile: true`, files ignore `.local-data/**`.
- `vitest.config.ts`: `test.projects: ["packages/*", "tools"]`.

- [ ] **Step 3: Check the engines guard**

Run: `node --version && pnpm install` under Node 22.
Expected: install stops with an "Unsupported engine" error naming `>=24 <25`. Then switch to Node 24 (`nvm install 24 && nvm use`) and run `pnpm install`. Expected: succeeds and writes `pnpm-lock.yaml`.

- [ ] **Step 4: Write the failing clock tests in `packages/core/src/clock.test.ts`**

```ts
import { describe, expect, it } from 'vitest';
import { FakeClock, systemClock } from './clock.ts';

describe('FakeClock', () => {
  it('returns the start time until advanced', () => {
    const clock = new FakeClock(new Date('2026-10-25T20:00:00Z'));
    expect(clock.now().toISOString()).toBe('2026-10-25T20:00:00.000Z');
  });

  it('advances by milliseconds', () => {
    const clock = new FakeClock(new Date('2026-10-25T20:00:00Z'));
    clock.advance(2 * 60 * 60 * 1000);
    expect(clock.now().toISOString()).toBe('2026-10-25T22:00:00.000Z');
  });

  it('can be set to an exact moment', () => {
    const clock = new FakeClock(new Date('2026-10-25T20:00:00Z'));
    clock.set(new Date('2026-10-26T08:00:00Z'));
    expect(clock.now().toISOString()).toBe('2026-10-26T08:00:00.000Z');
  });

  it('returns a copy, so callers cannot move the clock', () => {
    const clock = new FakeClock(new Date('2026-10-25T20:00:00Z'));
    clock.now().setUTCHours(0);
    expect(clock.now().toISOString()).toBe('2026-10-25T20:00:00.000Z');
  });

  it('rejects moving backwards', () => {
    const clock = new FakeClock(new Date('2026-10-25T20:00:00Z'));
    expect(() => clock.advance(-1)).toThrow(RangeError);
  });
});

describe('systemClock', () => {
  it('returns the current time', () => {
    const before = Date.now();
    const now = systemClock.now().getTime();
    expect(now).toBeGreaterThanOrEqual(before);
  });
});
```

- [ ] **Step 5: Run the tests to verify they fail**

Run: `pnpm test`
Expected: FAIL, `./clock.ts` cannot be resolved.

- [ ] **Step 6: Implement `Clock`, `systemClock` and `FakeClock` in `packages/core/src/clock.ts`**

`FakeClock` stores milliseconds and returns `new Date(ms)` from `now()`. `advance` throws `RangeError` for negative values. `packages/core/src/index.ts` re-exports everything from `./clock.ts`. `packages/core/package.json`: name `@plastic-barrel/core`, `exports: { ".": "./src/index.ts" }`, script `typecheck: tsc --noEmit -p tsconfig.json`. `packages/core/tsconfig.json` extends `../../tsconfig.base.json` and includes `src`.

- [ ] **Step 7: Run the full check**

Run: `pnpm check`
Expected: Biome reports no errors, typecheck passes, 6 tests pass.

- [ ] **Step 8: Commit**

```bash
git add .nvmrc .npmrc .gitignore package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json biome.json vitest.config.ts packages/core
git commit -m "build: add pnpm workspace with core clock"
```

### Task 2: Lint rule against direct time access in domain code

**Files:**
- Create: `tools/biome/no-direct-time.grit`
- Modify: `biome.json` (register the plugin)

**Interfaces:**
- Consumes: `Clock` from Task 1. The rule's message points to it.

- [ ] **Step 1: Write the plugin**

A GritQL plugin that reports `Date.now()` and `new Date()` with no arguments, with the message "Use the injected Clock (@plastic-barrel/core) instead of reading the system time." It applies to `packages/*/src/**`, but not to `packages/core/src/clock.ts` and not to `*.test.ts` files. Check the current Biome docs through context7 for how to scope a plugin to paths (an `overrides` entry, or a filename condition inside the pattern) and use whichever Biome 2.6 supports.

- [ ] **Step 2: Verify the rule fires**

Create a throwaway file `packages/core/src/tmp-time.ts` containing `export const t = Date.now();` and `export const d = new Date();`.
Run: `pnpm lint`
Expected: two diagnostics with the message above. `packages/core/src/clock.ts` and `clock.test.ts` produce none.

- [ ] **Step 3: Remove the throwaway file and re-run**

Run: `rm packages/core/src/tmp-time.ts && pnpm check`
Expected: all green.

- [ ] **Step 4: Commit**

```bash
git add tools/biome biome.json
git commit -m "build: forbid direct system time access in package sources"
```

### Task 3: Private terms checker

**Files:**
- Create: `tools/private-terms/check.ts`, `tools/private-terms/check.test.ts`, `tools/package.json`, `tools/tsconfig.json`
- Modify: `pnpm-workspace.yaml` (add `tools`), root `package.json` (`typecheck` also covers `tools`)

**Interfaces:**
- Produces:
  - `parseTerms(fileText: string): string[]`: trims lines, drops blank lines and lines starting with `#`, lower-cases with `toLocaleLowerCase('und')`, removes duplicates.
  - `findPrivateTerms(text: string, terms: string[]): Array<{ term: string; line: number }>`: case-insensitive substring search, 1-based line numbers, one entry per term per line.
  - `addedLines(diff: string): string`: keeps only lines that start with `+` but not `+++`, without the leading `+`.
  - CLI: `node tools/private-terms/check.ts --staged` checks the added lines of `git diff --cached -U0`; `node tools/private-terms/check.ts --message <file>` checks a commit message file. Reads the file named by the `PRIVATE_TERMS_FILE` environment variable, or `.private-terms` in the repository root (`git rev-parse --show-toplevel`). Exit code 0 when clean or when the file is missing (prints `No .private-terms file, skipping the private terms check.`), 1 on any match (prints `Private term "<term>" found at line <n>.` per match). The CLI runs only when the file is executed directly (`import.meta.main`).

- [ ] **Step 1: Write the failing tests in `tools/private-terms/check.test.ts`**

```ts
import { describe, expect, it } from 'vitest';
import { addedLines, findPrivateTerms, parseTerms } from './check.ts';

describe('parseTerms', () => {
  it('drops comments and blank lines and lower-cases terms', () => {
    expect(parseTerms('# comment\n\nWhiskers\n  mittens.example  \nwhiskers\n')).toEqual([
      'whiskers',
      'mittens.example',
    ]);
  });
});

describe('findPrivateTerms', () => {
  it('finds terms case-insensitively with line numbers', () => {
    expect(findPrivateTerms('a\nhello WHISKERS\n', ['whiskers'])).toEqual([
      { term: 'whiskers', line: 2 },
    ]);
  });

  it('matches Cyrillic terms regardless of case', () => {
    expect(findPrivateTerms('ПУШОК спить', parseTerms('пушок'))).toEqual([
      { term: 'пушок', line: 1 },
    ]);
  });

  it('returns nothing for clean text', () => {
    expect(findPrivateTerms('a cat wand toy', ['whiskers'])).toEqual([]);
  });
});

describe('addedLines', () => {
  it('keeps only added lines, so removing a leak is allowed', () => {
    const diff = [
      '--- a/notes.md',
      '+++ b/notes.md',
      '@@ -1 +1 @@',
      '-printed for whiskers',
      '+printed for a customer',
    ].join('\n');
    expect(addedLines(diff)).toBe('printed for a customer');
    expect(findPrivateTerms(addedLines(diff), ['whiskers'])).toEqual([]);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run tools`
Expected: FAIL, `./check.ts` cannot be resolved.

- [ ] **Step 3: Implement the functions and the CLI in `tools/private-terms/check.ts`**

Erasable TypeScript only, so Node 24 runs the file directly. Use `node:child_process` `execFileSync` for git and `node:fs` for files.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm vitest run tools`
Expected: 5 tests pass.

- [ ] **Step 5: Check the CLI by hand**

Run: `PRIVATE_TERMS_FILE=/nonexistent node tools/private-terms/check.ts --staged; echo "exit=$?"`
Expected: the skip notice and `exit=0`.
Run: `printf 'whiskers\n' > /tmp/pt-test && printf 'chore: feed whiskers\n' > /tmp/msg-test && PRIVATE_TERMS_FILE=/tmp/pt-test node tools/private-terms/check.ts --message /tmp/msg-test; echo "exit=$?"; rm /tmp/pt-test /tmp/msg-test`
Expected: `Private term "whiskers" found at line 1.` and `exit=1`. Never test with a term from the real `.private-terms`.

- [ ] **Step 6: Commit**

```bash
git add tools/package.json tools/tsconfig.json tools/private-terms pnpm-workspace.yaml package.json pnpm-lock.yaml
git commit -m "build: add private terms checker"
```

### Task 4: Git hooks and commit message rules

**Files:**
- Create: `lefthook.yml`, `commitlint.config.ts`
- Modify: root `package.json` (devDependencies `lefthook`, `@commitlint/cli`, `@commitlint/config-conventional`; script `prepare: lefthook install`)

**Interfaces:**
- Consumes: `node tools/private-terms/check.ts --staged | --message <file>` from Task 3.

- [ ] **Step 1: Write `commitlint.config.ts`**

Extends `@commitlint/config-conventional`. `type-enum` is exactly `feat, fix, docs, refactor, perf, test, build, ci, chore, revert`. `header-max-length` 72. Scope stays optional and free-form.

- [ ] **Step 2: Write `lefthook.yml`**

`pre-commit` (parallel): `pnpm exec biome check --staged --no-errors-on-unmatched`; `node tools/private-terms/check.ts --staged`; gitleaks on staged changes when the binary exists, otherwise print `gitleaks is not installed, skipping (CI runs it).` and exit 0 (use the gitleaks 8.30 staged-scan command; check its CLI help).
`commit-msg`: `pnpm exec commitlint --edit {1}`; `node tools/private-terms/check.ts --message {1}`.

- [ ] **Step 3: Install hooks and verify rejections**

Run: `pnpm install` (the `prepare` script installs hooks).
Then `git commit --allow-empty -m "Added stuff."`. Expected: rejected by commitlint (subject case, trailing period, missing type).
Then `git commit --allow-empty -m "chore: check hooks" -m "Co-Authored-By: Claude <noreply@anthropic.com>"`. Expected: accepted. Drop it with `git reset --soft HEAD~1`.
Without gitleaks on `PATH`, the notice appears and the commit is not blocked.

- [ ] **Step 4: Commit**

```bash
git add lefthook.yml commitlint.config.ts package.json pnpm-lock.yaml
git commit -m "build: add git hooks for lint, commit messages and privacy"
```

### Task 5: CI and dependency updates

**Files:**
- Create: `.github/workflows/ci.yml`, `.github/workflows/pr-title.yml`, `renovate.json`

**Interfaces:**
- Consumes: `pnpm lint`, `pnpm typecheck`, `pnpm test` from Task 1.

- [ ] **Step 1: Write `.github/workflows/ci.yml`**

Triggers: `push` to `main`, `pull_request`. Job `check`: checkout, `pnpm/action-setup` (version from `packageManager`), `actions/setup-node` with `node-version-file: .nvmrc` and pnpm cache, `pnpm install --frozen-lockfile`, then `pnpm lint`, `pnpm typecheck`, `pnpm test` as separate steps. Job `gitleaks`: checkout with `fetch-depth: 0`, `gitleaks/gitleaks-action@v3` with `GITHUB_TOKEN`. Default `permissions: contents: read`.

- [ ] **Step 2: Write `.github/workflows/pr-title.yml`**

Trigger `pull_request_target` on `opened, edited, synchronize, reopened`. `amannn/action-semantic-pull-request@v6` with the same type list as commitlint and `requireScope: false`. `permissions: pull-requests: read`.

- [ ] **Step 3: Write `renovate.json`**

Extends `config:recommended` and `helpers:pinGitHubActionDigests`. Weekly schedule (`before 6am on monday`), non-major updates grouped, `rangeStrategy: pin` for devDependencies, `semanticCommits: enabled`.

- [ ] **Step 4: Validate locally**

Run: `npx --yes action-validator .github/workflows/ci.yml .github/workflows/pr-title.yml` and `npx --yes --package renovate -- renovate-config-validator renovate.json`.
Expected: no errors from either.

- [ ] **Step 5: Commit**

```bash
git add .github/workflows renovate.json
git commit -m "ci: add checks, PR title lint and Renovate config"
```

### Task 6: Licence, README and agent instructions

**Files:**
- Create: `LICENSE`, `README.md`, `CLAUDE.md`, `.mcp.json`
- Modify: `AGENTS.md`, `CONTRIBUTING.md`

- [ ] **Step 1: Add the licence**

Run: `gh api licenses/agpl-3.0 --jq .body > LICENSE`
Expected: the file starts with `GNU AFFERO GENERAL PUBLIC LICENSE` and `Version 3, 19 November 2007`.

- [ ] **Step 2: Write `README.md`**

At most one screen: the name, what it is (spec 1.1 and 1.4 in plain words), status "early development, not usable yet", links to the spec, `CONTRIBUTING.md` and `AGENTS.md`, licence line. No badges, no emoji, no feature lists for features that do not exist yet.

- [ ] **Step 3: Update `AGENTS.md`**

Replace the "being bootstrapped" note with: requirements (Node 24 via `.nvmrc`, pnpm through `packageManager`), commands (`pnpm install`, `pnpm check`, `pnpm lint`, `pnpm format`, `pnpm typecheck`, `pnpm test`), repository layout (`packages/`, `tools/`, `docs/superpowers/specs`, `docs/superpowers/plans`, `docs/research`, `docs/adr`), and two rules: domain code gets time from `Clock` (the lint rule from Task 2 enforces it), and run `pnpm check` before every commit. Keep every existing hard rule unchanged.

- [ ] **Step 4: Write `CLAUDE.md`**

First line `@AGENTS.md`. Then a short Claude Code section: use the humanizer and avoid-ai-writing skills for all prose (docs, ADRs, PR and issue text, UI copy); use karpathy-guidelines when writing or reviewing code; use the context7 MCP for library documentation instead of answering from memory.

- [ ] **Step 5: Write `.mcp.json`**

One server, `context7`, type `http`, URL `https://mcp.context7.com/mcp`. The design MCP is chosen during M1 mockups.

- [ ] **Step 6: Update `CONTRIBUTING.md`**

Replace the bootstrap note with a "Setup" section (Node 24 via `nvm use`, `pnpm install` installs the git hooks, optional `gitleaks` binary) and change "will be enforced once the repository tooling lands" to describe the hooks and CI that now exist.

- [ ] **Step 7: Check prose and run the full check**

Run the humanizer and avoid-ai-writing skills over `README.md`, `AGENTS.md`, `CLAUDE.md` and `CONTRIBUTING.md`, then `pnpm check`.
Expected: all green.

- [ ] **Step 8: Commit**

```bash
git add LICENSE README.md CLAUDE.md .mcp.json AGENTS.md CONTRIBUTING.md
git commit -m "docs: add licence, readme and agent instructions"
```

### Task 7: Architecture decision records

**Files:**
- Create: `docs/adr/README.md` and the ADRs below.

Format for every ADR: title, `Status: Accepted`, `Date: 2026-10-25`, sections Context, Decision, Consequences, and a "Spec" line with the section numbers it comes from. Plain English, one page or less each. `docs/adr/README.md` explains the format and lists the records.

| File | Decision | Spec sections |
|---|---|---|
| `0001-record-architecture-decisions.md` | Keep ADRs in `docs/adr` | none |
| `0002-typescript-monorepo.md` | TypeScript, Node 24, pnpm workspace, Biome, vitest | 7.1, 7.9 |
| `0003-postgresql-with-kysely.md` | PostgreSQL only, Kysely, SQLite as the likely second dialect | 7.3 |
| `0004-fastify-and-public-api.md` | Fastify, no NestJS, OpenAPI 3.1 and AsyncAPI, one generated client for UI and extensions | 5.3, 7.2 |
| `0005-tapable-hooks-and-bridge.md` | tapable hooks, our own timeouts, bridge module, API designed without knowing its consumer | 5.1.4–5.1.6, 5.3.1 |
| `0006-react-spa.md` | React + Vite SPA, TanStack, React Aria Components, Tailwind tokens, Lingui, no Russian | 2.2.6, 7.4–7.8 |
| `0007-single-instance-core.md` | One core instance, about 50 printers, scaling in backlog | 5.1.2, 5.1.3, 12.4 |
| `0008-agpl-licence.md` | AGPL-3.0 | 9.8 |
| `0009-commits-and-ai-disclosure.md` | Conventional Commits, squash merge, AI disclosure and the PR trap line | `CONTRIBUTING.md` |

- [ ] **Step 1: Write the ten files**

- [ ] **Step 2: Check prose**

Run the humanizer and avoid-ai-writing skills over every ADR. Then `pnpm lint`.
Expected: green.

- [ ] **Step 3: Commit**

```bash
git add docs/adr
git commit -m "docs: add architecture decision records"
```

### Task 8: Spec PDF builder

**Files:**
- Create: `tools/spec-pdf/build.py`, `tools/spec-pdf/template.en.html`, `tools/spec-pdf/template.uk.html`, `tools/spec-pdf/README.md`
- Modify: root `package.json` (script `spec:pdf`)

**Interfaces:**
- CLI: `python3 tools/spec-pdf/build.py <markdown> <output.pdf> --lang en|uk`. Converts the numbered `{x.y}` markdown with pandoc, wraps `C` and `Q` items in coloured blocks, renders with headless Chrome. The body starts at the first line that begins with `Sources:` (en) or `Джерела:` (uk).
- Root script: `pnpm spec:pdf` builds the English spec to `.local-data/review/spec-en.pdf`.

- [ ] **Step 1: Move the working builder from the session scratchpad into `tools/spec-pdf/`**

Merge the two current templates into the two files above; `build.py` takes the language flag instead of positional template and marker arguments and calls Chrome itself (`google-chrome --headless=new --no-pdf-header-footer --virtual-time-budget=15000 --print-to-pdf=...`). The README lists the dependencies (Python 3, pandoc, Google Chrome) and both commands.

- [ ] **Step 2: Verify**

Run: `pnpm spec:pdf && pdfinfo .local-data/review/spec-en.pdf | grep Pages`
Expected: a PDF of about 20 pages. Open page 4 and check that the margin numbers are visible.

- [ ] **Step 3: Commit**

```bash
git add tools/spec-pdf package.json
git commit -m "build: add spec PDF builder"
```

### Task 9: Push and pull request (owner)

- [ ] **Step 1: Final check**

Run: `pnpm check`
Expected: all green. Every commit on the branch already passed the private terms hook.

- [ ] **Step 2: Push the branch**

Run: `git push -u origin chore/m0-skeleton`

- [ ] **Step 3: Hand over to the owner**

The executing agent does not write AI attribution. Give the owner this command, which opens the PR in the browser with the repository template (the template carries the AI disclosure line):

```bash
gh pr create --web --base main --head chore/m0-skeleton --title "build: add repository skeleton for M0"
```

When merging, the owner squashes and adds `Co-Authored-By: Claude <noreply@anthropic.com>` to the squash commit message.

- [ ] **Step 4: Manual settings the owner applies once (not code)**

Install the Renovate GitHub app for the repository. Branch protection for `main` (require PR and the `check`, `gitleaks` and PR title checks) needs GitHub Pro for private repositories; apply it when the repository goes public or the plan allows it.
