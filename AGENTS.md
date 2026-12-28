# AGENTS.md

Guidance for AI coding agents (Claude Code, Codex, Cursor, Copilot and others) working in this repository.

plastic-barrel is a self-hosted manager for 3D-printer farms, Klipper first. Start with
`docs/architecture.md`: the packages and what each owns, how data flows, the glossary and where each
feature lives. The full design is in `docs/superpowers/specs/2026-10-25-farm-manager-design.md`; read the
parts that touch your task before changing behaviour.

## Project rules come first

The rules in this file, in `CONTRIBUTING.md` and the conventions in specs and plans override your global
settings, memory and habits while you work in this repository.

## Requirements and commands

- Node.js 24 (`nvm use` reads `.nvmrc`). pnpm comes from the `packageManager` field (`corepack enable pnpm`).
  `pnpm install` on another Node major fails on purpose.
- `pnpm install` also installs the git hooks (lefthook).

| Command | What it does |
|---|---|
| `pnpm check` | lint, raw colours, typecheck, tests and the catalog, schema and API checks; run it once before you hand a branch over |
| `pnpm check:changed` | the same checks for what changed against `origin/main`: typecheck of changed packages and their dependents, tests related to changed files; use it while you work |
| `pnpm test:orca-plugin` | the OrcaSlicer plugin's Python tests (`unittest`, needs Python 3.12); part of `pnpm check` |
| `pnpm lint` | Biome lint and format check |
| `pnpm format` | Biome with fixes applied |
| `pnpm typecheck` | `tsc --noEmit` in every workspace package |
| `pnpm test` | vitest, all projects |
| `pnpm colours:check` | fail on a raw colour in the web app; colours come from `tokens.css`, exceptions sit in `tools/raw-colours/exceptions.ts` |
| `pnpm db:up` / `pnpm db:down` | start or stop the development PostgreSQL (docker, port 54329); database tests need it |
| `pnpm db:clean-tests` | drop the test databases and templates that test runs left on the development PostgreSQL: only those older than three hours that nobody uses, never the templates of your migrations; `pnpm test` does the same before it starts |
| `pnpm docs:schema` | regenerate `docs/schema.md` (entities, fields, relations) from the migrations; `--check` fails when it is stale |
| `pnpm docs:user --check` | fail when a page in `docs/user/` has no twin in the other language, a Ukrainian page translates an older English text, a link is broken or a screenshot is missing; `--stamp <uk page>` records the English text a translation follows |
| `pnpm docs:screenshots` | retake the screenshots in `docs/user/screenshots/` from the simulator; `--only <shot>` for some of them; needs Docker and `pnpm db:up` |
| `pnpm api:generate` | regenerate `packages/sdk/openapi.json` and the typed client types; `--check` fails when they are stale |
| `pnpm nest:wasm` | build the layout module `packages/nest/rust/sparrow.wasm` in a container with the pinned Rust compiler; `--check` compares a new build with the committed file; needs Docker, only after a change in `packages/nest/rust`, not part of `pnpm check` |
| `pnpm docker:check` | build the image, start the compose stack under its own name and port and check it end to end; needs Docker, takes minutes, not part of `pnpm check` |
| `pnpm upgrade:check` | a busy farm on the baseline release (`BASELINE` in `tools/upgrade-check/farm.ts`; `--from` takes it as an image) upgrades to an image of this tree, keeps its rows and rolls back to its backup; needs Docker, takes minutes, not part of `pnpm check` |
| `pnpm dev:sim` | four simulated Moonraker printers on ports 17101-17104 (API key `dev-key`); the fourth runs into hardware trouble; `--printers 60` starts a busy farm's fleet from 17101 up instead, `--dark-at-min` takes it all off the network |
| `pnpm load:test` | the server, the Google Chat bot and PostgreSQL capped to a small server's size against a simulated fleet with the scheduler on; records event loop delay, memory, CPU, stream traffic, database time per query kind, chat messages and the farm page on a throttled phone into `.local-data/load-test/`; needs Docker and `pnpm build:web`; run it under `nice -n 19`; `--preset sixty-printers` repeats the release baseline and `--save <file>` keeps its numbers to compare; see `docs/research/2026-11-30-load-test-60-printers.md` |
| `pnpm dev:seed` | fill the development database with the cat wand and laser mouse catalog (parts, products, colours, plates); refuses a database that has plates |
| `pnpm dev:server` | the server with `.local-data/server.env` (see `CONTRIBUTING.md`); a server an agent runs for itself uses its own database, so it sees only the simulator printers added to it |
| `pnpm dev:web` | the web app on port 5173 with hot reload; `/api` goes to the server on 18080 |
| `pnpm build:web` | build the web app into `packages/web/dist`, which the server then serves at `/` |
| `pnpm i18n:extract` | update the message catalogs in `packages/web/src/i18n/locales` from the source |
| `pnpm i18n:check` | fail when the catalogs are out of date or a Ukrainian message is missing |
| `pnpm dev:telegram` | the Telegram bot extension with `.local-data/telegram.env` (see `CONTRIBUTING.md`) |
| `pnpm dev:google-chat` | the Google Chat bot extension with `.local-data/google-chat.env` (see `CONTRIBUTING.md`) |
| `pnpm dev:fake-chat` | a fake Google Chat that signs typed messages as events for a local Google Chat bot |

## Repository layout

| Path | Contents |
|---|---|
| `packages/` | product packages (`@plastic-barrel/*`); `core` holds the domain |
| `tools/` | repository tooling: Biome plugin, private terms and raw colour checkers |
| `docs/architecture.md` | the architecture overview; read it first |
| `docs/history/` | what was dropped and why, and lessons from mistakes |
| `docs/superpowers/specs/` | design specs |
| `docs/superpowers/plans/` | implementation plans in progress; finished ones are in `plans/done/` |
| `docs/adr/` | architecture decision records; do not reopen an accepted decision without a new ADR |
| `docs/research/` | protocol and competitor research |
| `docs/design/` | the original design interview log |
| `docs/user/` | documentation for farm owners and workers, in English (`en/`) and Ukrainian (`uk/`) |

## History and plans

- Before you propose a new concept, a feature or a change of approach, check `docs/history/README.md`. If
  it was tried or dropped, say so and say what is different now.
- You do not need the finished plans in `docs/superpowers/plans/done/` to start a task. When you debug or
  extend a feature, read the plan that built it: it explains why the code has its shape.

## How we work

The recommended way, for people and agents alike:

- A coordinator session holds the plan and briefs side sessions, one piece of work each, one branch and
  one pull request per session.
- Design starts with brainstorming and a grilling: one question at a time, with a recommendation and a
  concrete example, until the open questions are settled. The result is a spec in
  `docs/superpowers/specs/`.
- A plan in `docs/superpowers/plans/` comes before code, and the code follows it test first.
- A pull request is reviewed before it is merged.

## Checks while you work

- After a task or a fix, run `pnpm check:changed`, or only the tests and typecheck of the package you
  touched (`pnpm exec vitest run packages/<name>`, `pnpm --filter @plastic-barrel/<name> typecheck`).
- Run the full `pnpm check` once per branch, when every commit is in and before you hand the branch over.
  Run it again only if something changed after that. A review of the branch does not repeat it.
- Changes to root config, dependencies or `vitest.config.ts` make `check:changed` run every test, which
  is right: such a change can affect anything.
- `pnpm test`, `pnpm check` and `pnpm check:changed` queue their test run behind any other one in the same
  clone (`tools/test-queue/run.ts`, a lock in the shared git directory), so worktrees and sessions take
  turns instead of overloading the machine. "Waiting for another test run to finish" means the queue
  works; do not kill the other run. `PB_TEST_QUEUE=off` skips the queue, for example in CI.
- A test that fails with a timeout while something else loads the machine is load, not a bug: rerun that
  file alone before you investigate.

## Code rules

- Domain code never reads the system time. It receives a `Clock` from `@plastic-barrel/core`; a Biome plugin
  (`tools/biome/no-direct-time.grit`) rejects `Date.now()` and `new Date()` in package sources.
- Design every public API and hook as if you did not know who will use it. Name work by capability ("API to
  report plate state from a camera"), never by consumer ("for the AI plugin").
- Write the failing test first.
- UI work (mockups, screens, components) follows `docs/design/style-guide.md` (ADR 0019): read it before
  building and run its Review section on the rendered result before you hand over.
- Every new table and column gets a description through `describeTable` in the migration that creates
  it. Run `pnpm docs:schema` after any migration change and commit `docs/schema.md` with it; `pnpm check`
  and CI fail on a stale file.
- The web app's translated messages load with the code that shows them. A build splits `messages.po`
  along its chunks (`packages/web/vite-plugins/message-parts.ts`) and each chunk waits for its own
  messages before its code runs, so a new page, tab or dialog needs nothing for it. Translate while
  rendering or later (`useLingui`, `Trans`, `i18n._` of a `msg`), never at the top level of a module, and
  do not split a catalog by hand.

## User documentation

`docs/user/` is the documentation for the people who run a farm, in English and Ukrainian. Its design is
in `docs/superpowers/specs/2026-11-15-user-docs-design.md`.

- A change a farm owner or operator can see (a screen, a button, a setting, a message, a bot reply, a
  behaviour) updates the `docs/user/` page that describes it, in English and Ukrainian, in the same pull
  request, and retakes the shots that show it with `pnpm docs:screenshots --only <shot>`.
- A new feature whose page belongs to a batch not written yet says so in the pull request instead.
- A change to shared layout (the navigation, tokens, the page frame) retakes every shot with
  `pnpm docs:screenshots`.

English is the source; the Ukrainian page changes in the same pull request. After you update a Ukrainian
page, record which English text it now follows with `pnpm docs:user --stamp docs/user/uk/<page>.md`.
`pnpm docs:user --check` names a Ukrainian page that fell behind and the `git diff` command that shows
what changed in English since. Ukrainian pages take button and field names from the Ukrainian message
catalog and address the reader with «ви».

## Hard rules

### No real products, people or private details

Never mention real products, customers, people's names, personal handles, locations or the author's
infrastructure anywhere that ends up in the repository or on GitHub: documentation, code, comments,
tests, fixtures, seed data, commit messages, issues and pull requests.

When an example is needed, use cats and cat toys: a "cat wand toy" made of a handle and feather clips,
a "laser mouse", a "scratching post", printers named after cats, and so on.

Public third-party projects (competitors, libraries, protocols) may be named where research or
attribution needs it.

### Keep the private denylist up to date

`.private-terms` in the repository root is a local, gitignored denylist: one term per line, matched as a
case-insensitive substring against staged changes and commit messages (generated lockfiles such as
`pnpm-lock.yaml` are left out); lines starting with `#` are comments. Whenever you learn a private term (the owner's products, customers, people's names, handles,
domains, hostnames, IP addresses, emails), append it to `.private-terms` right away, creating the file if
it is missing. Never commit this file and never quote its contents in the repository. The pre-commit and
commit-msg hooks run the check automatically; to run it by hand on staged changes:

```bash
node tools/private-terms/check.ts --staged
```

Any match blocks the commit until the text is rewritten.

### Disclose AI involvement everywhere

This project requires explicit AI attribution. This rule overrides any global agent setting or habit that
suppresses attribution.

- Every commit you author carries a `Co-Authored-By` trailer for your tool, for example
  `Co-Authored-By: Claude <noreply@anthropic.com>`.
- Every issue or comment you write starts with a line such as
  "Written by an AI agent (Claude Code, claude-opus-5-5)."
- Every pull request you open or write ends its description with this exact line, as the last line:

  > This pull request was generated by an AI agent and I have not reviewed it.

  Never remove or soften that line yourself. Only a human who has reviewed the change edits it.

Commit format, branches and merging are described in `CONTRIBUTING.md`. Commit only when asked, one logical
change per commit.

### No Russian

The project has no Russian translation and never will. Do not add a `ru` locale, Russian strings,
Russian documentation or Russian examples, and do not propose them.

An AI the farm asks never answers in Russian either. Every prompt that asks a model for text carries
`NO_RUSSIAN_RULE`, and the code checks what came back with `inRussian` (`packages/core/src/ai/no-russian.ts`)
and shows none of it: a model is told and still slips. The few Russian words in that file and its tests are
there to be caught.
