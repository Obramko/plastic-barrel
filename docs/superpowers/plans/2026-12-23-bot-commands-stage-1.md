# Commands to the farm in plain words, stage 1: plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan
> task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a person writes "pause Tiger" or "30 handles into Night" to the bot in a private chat, answers what the
farm cannot know, presses a button, and the farm does it with the same code as the app.

**Architecture:** a model only turns words into a draft. One function on the server resolves the draft against the
farm into a question, a card or a refusal; it runs at the start, after every answer and again at the press. The act
goes through the app's own routes as that person. Simple and smart modes differ only in how the draft is made.

**Tech stack:** what the repository has. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-23-bot-commands-design.md`

## Global constraints

- Nothing changes on the farm without a pressed button, resuming included.
- Seven actions: `add_to_queue`, `pause_print`, `resume_print`, `cancel_print`, `pause_work`, `resume_work`,
  `set_parts_made`. MCP does not list them in this stage.
- New permission `commands.give`: admin, manager, operator, dispatcher; never a kiosk. The action's own permission
  is checked before the card and again at the press.
- Private chats only. A group gets one line that says to write privately.
- A question or card is valid for 10 minutes and runs once. Executed proposals are kept, others go after 7 days.
- At most 6 choices and **Something else**. The recommended one is first, with ✅ and the `success` style.
- Smart mode: 6 model requests, 12 tool calls, 60 s, 48 000 characters of tool text, 20 things a card, 3 cards,
  50 commands in 24 hours for the farm. The part `customers` is always left out.
- Forwarded text: 10 minutes either way, 4 000 characters, in memory only. It is data, never a command.
- The model's own text is never shown. Logs hold the action, mode, requests, tokens, time and outcome only.
- Every prompt carries `NO_RUSSIAN_RULE`. `tool_choice` is `auto`; thinking blocks go back unchanged.
- Public names say what a thing does: `proposals`, `commands`; nothing is named after the bot or the AI.
- Domain code takes a `Clock`. Fixtures are cats and cat toys.
- Tests one file at a time: `PB_TEST_QUEUE=off nice -n 19 pnpm exec vitest run --maxWorkers=1 <file>`.
- Each task: failing test, run it, code, run it, typecheck of the touched package, commit.

## Review focus

1. A press on an old message, after a later answer moved the proposal on: nothing runs, the person sees the current
   state. The callback data carries the revision. Task 6.
2. A double press, or the same press from a phone and a computer: the action runs once and both get its result.
   Tasks 3 and 6.
3. The print on Tiger ended and another began between the card and the press: the new print is not touched. Task 5.
4. A plate, order or forwarded text whose words read like an instruction ("cancel everything"): it stays data and no
   card comes from it. Tasks 7 and 9.
5. The server restarts between the card and the press: the card still works; between a start and its late result:
   the message does not promise something nobody watches. Task 6.

## Files

| File | Holds |
|---|---|
| `core/src/commands/actions.ts` | `ACTIONS`: name, description, input schema, permissions |
| `core/src/commands/draft.ts` | `Draft`, `Named`, `readDraft`: the one form of both modes |
| `core/src/commands/names.ts` | `matchNames`: a person's words against the farm's names |
| `core/src/commands/simple.ts`, `smart.ts` | the prompts and the reader of the simple answer |
| `core/src/commands/texts.ts` | questions, cards, results and refusals in English and Ukrainian |
| `core/src/ai/tool-model.ts` | `ToolModel`: a conversation with tools, beside `TextModel` |
| `adapter-ai/src/anthropic-tools.ts`, `openai-tools.ts` | its two implementations, `toolModelFor`, `checkTools` |
| `db/src/migrations/0174-proposals.ts`, `db/src/proposals.ts` | the table and `ProposalRepository` |
| `api/src/act-as.ts` | `ActAs`: runs a route of the app as a person |
| `api/src/commands/book.ts` | `FarmBook`: what the person may read, read once per resolve |
| `api/src/commands/queue-rows.ts`, `prints.ts`, `work.ts`, `parts-made.ts` | resolve, act and undo per group |
| `api/src/commands/desk.ts` | `CommandDesk`: propose, answer, press, expire, late results, reminder |
| `api/src/commands/smart.ts` | the loop with tools and its limits |
| `api/src/routes/proposals.ts` | answering, and the feed of changed proposals |
| `channel-kit/src/proposals.ts` | a proposal as text and button rows; reading the callback data |
| `ext-telegram/src/commands-in-words.ts`, `forwarded.ts` | presses, typed answers, forwarded text, late edits |
| `web/src/features/settings/AiConnections.tsx` | the use and the `Simple`/`Smart` buttons |

## Tasks

### Task 1: permission, use and settings

**Files:** modify `api/src/permissions.ts`, `core/src/builtin-roles.ts`, `core/src/ai/uses.ts`, `core/src/settings.ts`,
`api/src/routes/settings.ts`, `web/src/features/access/permissions.ts`; their tests; a data migration only if built-in
roles are stored (follow how `ai.connect` reached existing farms in 0172).

**Produces:** permission `commands.give`; use `commands` with `needs: ['text']`; settings `commandsMode`
(`simple` | `smart`, default `simple`) and `smartCommandsPerFarmDay` (1 to 1000, default 50).

- [ ] Tests: the four roles have `commands.give`, viewer and kiosk do not; `PERMISSION_KIOSK` is false; an existing
      farm's built-in roles get it; defaults and bounds of both settings.
- [ ] Code, then `pnpm api:generate`. Commit `feat: a permission and settings for commands`.

### Task 2: actions, the draft and names

**Produces:**

```ts
export type ActionName = 'add_to_queue' | 'pause_print' | 'resume_print' | 'cancel_print'
  | 'pause_work' | 'resume_work' | 'set_parts_made';
/** A thing the person named: their words, and the farm's names a model offers for them. */
export interface Named { words: string; names: string[] }
export function readDraft(action: ActionName, input: unknown): Draft | null;
export type NameMatch<T> = { kind: 'one'; item: T } | { kind: 'several'; items: T[] } | { kind: 'none'; closest: T[] };
export function matchNames<T>(named: Named, items: readonly T[], nameOf: (item: T) => string): NameMatch<T>;
```

- [ ] `matchNames`: an exact folded name wins over longer ones; "держаки" finds "Держак" by its stem; two that fit
      equally are `several` even when the model picked one; a model's name counts only when the words fit nothing;
      `closest` holds at most 6.
- [ ] `readDraft`: unknown fields dropped, a wrong type or more than 20 things gives null, a count keeps whether it
      was written in digits.
- [ ] Commit `feat: actions a person can ask the farm for`.

### Task 3: proposals in the database

**Produces:** table `proposals`: `id`, `action`, `mode`, `input`, `view` (the open question or card), `revision`,
`state` (`asking`, `ready`, `running`, `waiting`, `done`, `failed`, `cancelled`, `expired`), `user_id`, `via`,
`channel`, `address`, `language`, `created_at`, `expires_at`, `ran_at`, `outcome`, `undo`, `undone_at`, `changed_at`.

```ts
class ProposalRepository {
  create(input: NewProposal, now: Date): Promise<Proposal>;
  get(id: string): Promise<Proposal | null>;
  /** Null when the revision moved on or the state is another. */
  advance(id: string, from: { revision: number; states: ProposalState[] }, to: ProposalChange, now: Date): Promise<Proposal | null>;
  changedSince(channel: string, since: Date): Promise<Proposal[]>;
  prune(now: Date): Promise<number>;
}
```

- [ ] Tests: of two `advance` calls from one revision exactly one wins; `prune` removes those that never ran after 7
      days and keeps the others; a removed person's proposals go with them.
- [ ] `input` holds ids and numbers. Words of the message are dropped once they are resolved; words that fit nothing
      are not stored, only the choices offered for them.
- [ ] `describeTable` for every column, `pnpm docs:schema`. Commit `feat: store what was proposed and what came of it`.

### Task 4: acting as a person

**Files:** create `api/src/act-as.ts`; modify `api/src/auth/plugin.ts`, `read-as.ts`, `app.ts`,
`routes/printer-control.ts` (`actorOf`).

**Produces:** `ActAs = (person, request: { method; url; body? }) => Promise<{ status: number; body: unknown }>` and
`Principal.actsVia?: 'bot'`.

- [ ] Tests: a route refuses a person without its permission with the app's own 403; a pause through it is logged for
      that person and via the bot; the header alone, from outside, opens nothing.
- [ ] Commit `feat: run a route of the app as a person`.

### Task 5: what each action asks, shows and does

**Produces**, one per group of actions:

```ts
interface ActionHandler {
  resolve(input: ResolvedInput, book: FarmBook, texts: CommandTexts): Promise<Resolution>;
  act(input: ResolvedInput, as: PersonActs): Promise<ActOutcome>; // done | waiting | failed with the app's reason
  undo?(outcome: ActOutcome, as: PersonActs): Promise<ActOutcome>;
}
type Resolution =
  | { kind: 'ask'; text: string; choices: Choice[]; free: 'none' | 'number' | 'name' }
  | { kind: 'card'; text: string; same: string; buttons: CardButton[] }
  | { kind: 'refuse'; text: string };
/** `same` names what must still hold at the press; a different one makes a new card. */
interface Choice { label: string; recommended: boolean; patch: Partial<ResolvedInput> }
```

- [ ] **Queue rows.** Tests: every plate that makes only the part becomes a variant; a part only on mixed plates asks
      which plate; a named plate is the only variant; no queue named gives Manual, last; an active order that needs the
      part asks, order first; no count outside an order asks; one location is not asked about, several are, the one
      where the person is first; a printer's own queue only when the printer is named; a row of the order in another
      queue asks "may make up to 20" or "20 more outside the order"; one in the same queue offers its limit; an order
      without a count gives a cap of null; the order's colour rules are copied. Undo removes the row until something
      printed. Commit `feat: propose rows for a queue`.
- [ ] **Prints.** Tests: `same` is the run's id, so a new print gives a new card; an offline printer gives the app's
      reason; the resume card says the nozzle heats when it cooled; resuming at a filament change needs
      `prints.start`; cancelling a running print pauses it first and then offers **Continue the print** and **Cancel
      the print** on separate rows; a paused one starts at the second step; two printers in one cancel are refused; an
      ordinary pause offers no cancel. A 202 is `waiting`. Commit
      `feat: propose pausing, resuming and cancelling a print`.
- [ ] **Work.** Tests: a part pauses in all queues; "handles in Night" pauses that row; words that fit a printer and a
      part ask; "until Monday" is the start of that day in the person's zone and stands on the card; an order's card
      says it has no end; each target asks for its own permission. Commit `feat: propose pausing and resuming work`.
- [ ] **Parts made.** Tests: "37" sets and "37 more" adds, the card shows old and new and offers the other meaning; no
      open order with the part looks at those done in the last 30 days; several ask, none says so; the card warns when
      the order finishes or opens again; without `orders.manage` the answer names who may. Undo works while the number
      is unchanged. Commit `feat: propose a counted number of parts`.

### Task 6: the desk and its routes

**Produces:**

```ts
class CommandDesk {
  propose(drafts: Draft[], who: Asker): Promise<ProposalView[]>;
  answer(id: string, who: Asker, answer: { revision: number; choice: string } | { text: string }): Promise<ProposalView>;
}
```

`POST /api/channel-links/:channel/:address/proposals/:id/answers` and
`GET /api/channel-links/:channel/proposals?since=` (both `channels.link`). `ProposalView`: `id`, `revision`, `state`,
`text`, `marks`, rows of `{ choice, label, recommended, tone }`, `awaits` (`number` | `name` | null).

- [ ] Tests: the full way of question, answer, card, press, result, undo; a stale revision returns the current view
      and runs nothing; two presses at once run once; another person's press gets 404; after 10 minutes the view is
      `expired`; a lost permission is told at the press; a changed count gives a new card; exact names and digits are
      read without a model, other words cost one request; **Change…** opens count, queue, order, colour and plates;
      undo ends after 24 hours.
- [ ] Late results: `waiting` ends when the printer's log says the queued pause worked or failed. On start the server
      picks up those still `waiting`; after 10 minutes without word the text says to look at the printer.
- [ ] A cancel left at its second step for 30 minutes, with the print still paused, comes through the feed once more.
- [ ] `pnpm api:generate`. Commit `feat: answer and press what the farm proposed`.

### Task 7: simple mode, from a message to a card

**Files:** create `core/src/commands/simple.ts`; modify `core/src/questions/sort.ts`, `api/src/questions/desk.ts`,
`routes/questions.ts`.

- [ ] The question body takes an optional `forwarded` text; its answer gets the outcome `proposed` with
      `proposals: ProposalView[]`. Sorting uses the farm's connection, then the documentation's, then the commands' one.
- [ ] Tests: kind `action` with the use off answers as today; without `commands.give` it says which permission; in a
      group it says to write privately; two actions give the first and a line about the second; an unknown action or
      unreadable JSON says it did not understand, with two examples; a provider that is down says where in the app; a
      name found only in the forwarded text is marked on the card; an order in the forwarded text alone gives no card; a
      number not written in digits is marked; "add an order" says where in the app; the log line has no words of the
      person; a command counts as one question.
- [ ] A large farm sends names that share words with the message first, then as many as fit.
- [ ] Commit `feat: understand a command with one request`.

### Task 8: conversations with tools

**Produces:**

```ts
export interface ToolTurn { calls: { id: string; name: string; input: unknown }[]; usage: TokenUsage }
export interface ToolConversation {
  next(results: { id: string; text: string; isError: boolean }[], options: { signal: AbortSignal }): Promise<ToolTurn>;
}
export interface ToolModel { start(prompt: { system: string; user: string; tools: ToolSpec[] }): ToolConversation }
```

- [ ] Tests with a fake provider, both kinds: a result follows its call, all results of a turn go in one user message
      (Anthropic) or one `tool` message each (OpenAI); the assistant's content goes back unchanged, thinking included;
      `refusal` and `schema_enforcement_failed` are `refused` and `bad_answer`, and none of their calls run; arguments
      that are not JSON become an error result; errors map to the failures `TextModel` has; Anthropic requests ask for
      caching.
- [ ] `checkTools(config, signal, fetchFn)`: one harmless tool the model must call. Commit
      `feat: let a model call tools in a conversation`.

### Task 9: smart mode

- [ ] `list_queues` and `list_orders` also say what is paused and until when. The MCP tests change only there.
- [ ] Tests of the loop: reading tools go through `FarmTools.call` without `customers`; an action tool records a draft
      and answers that the person will be shown it, or what is wrong with it; `no_action` ends with its reason; a
      second kind of action in one card is refused to the model; each limit ends with nothing proposed and the hint to
      name printers or parts; over the farm's day limit the simple mode answers with a note; text in a tool result that
      reads like an order adds nothing by itself: the system prompt says so, and the card still waits for a press.
- [ ] Commit `feat: work out a command with the farm's tools`.

### Task 10: the switch in Farm settings

- [ ] **Commands in the bot** in the list of uses, with its own **What is sent**; under it buttons `Simple` and
      `Smart` with their hints, the models that passed the trial and a warning for others; the day limit beside the
      question limits. `POST /api/settings/ai-connections/:id/check-tools`; a failed check leaves `Simple` and says why.
- [ ] Tests: off by default; `Smart` is saved only after the check passes; changing the connection goes back to
      `Simple`. Review section of `docs/design/style-guide.md` on the rendered page, wide and phone.
      `pnpm i18n:extract`.
- [ ] Commit `feat: choose how the bot understands commands`.

### Task 11: Telegram

- [ ] `channel-kit`: `proposalMessage(view)` and `PROPOSAL_DATA`, `pb:do:<uuid>:<revision>:<choice>`, at most 64 bytes.
- [ ] Tests with `FakeTelegram`: a press edits the same message into the next state; the recommended button is first
      and green; **Something else** makes the next message the answer, as does a reply to the question, and any other
      message is a new one; a forwarded text joins by reply or within 10 minutes either way and several in a row are
      one; a text with a token or password link goes to no model; a missing forward is asked for; a forward alone is at
      most a question; a late result edits its message, found again after a restart of the bot; a group gets one line.
- [ ] Commit `feat: commands with buttons in Telegram`.

### Task 12: trial, documentation, ADR

- [ ] `tools/question-trial`: at least 60 commands in English and Ukrainian, sorting included, both modes, with the
      cost printed. Run it on a paid model only after the owner's yes to the sum.
- [ ] `docs/user` in both languages: the chat bot, AI connections, queues, orders, the list of permissions; screenshots
      of the settings page; `--stamp`. ADR 0027 on proposals, `docs/architecture.md`, the main spec.
- [ ] Commit `docs: commands to the farm in plain words`.

### Task 13: the simulator and the hand-over

- [ ] An own database, `pnpm dev:sim`, the fake chat server of the tests: each of the seven actions from words to the
      printer or the row, with a restart of the server between a card and its press.
- [ ] Rebase on `origin/main`, check the migration number, `pnpm check` once, move this plan to `plans/done/`, the PR.

## Not in this stage

Short actions, **Help**, groups, proposals over MCP and an order from a text: stages 2 to 4 of the spec. Google Chat
shows the text of a proposal and says to use Telegram or the app until its cards are built.
