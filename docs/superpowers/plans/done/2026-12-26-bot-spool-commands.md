# The spool and the filament from a chat: plan

**Goal:** "change the spool on Tiger T0, galaxy red" ends in a button that writes the spool down; "load" and "unload" end in a
card that heats the nozzle and runs the printer's macro.

**Spec:** `docs/superpowers/specs/2026-12-23-bot-commands-design.md`, "The spool and the filament".

**Architecture:** three more actions in the list of stage 1. Each has a handler that reads the farm through the app's own
routes and acts through them. No new table, route or dependency.

## Tasks

- [x] **The actions and the draft.** `core/src/commands/actions.ts`, `draft.ts`: `set_spool` with a printer, a head, a filament and
  a spool number; `load_filament` and `unload_filament` with a printer and a head. A printer that is left out is asked for.
- [x] **The texts.** `core/src/commands/texts.ts`: questions, cards, results and refusals in both languages; `notOffered` names the
  new commands.
- [x] **Writing a spool down.** `api/src/commands/spools.ts`: the printer, the head, the spools that fit, a button for each, the
  spool put back. `PUT /api/printers/{id}/filament`.
- [x] **Loading and unloading.** `api/src/commands/filament.ts`: the temperature, the refusals, the act that goes on after the
  answer, its end from the printer's log. `POST /api/printers/{id}/maintenance/{action}`.
- [x] **The names.** `api/src/commands/reader.ts`: the farm's filaments join the names a model gets.
- [x] **Sorting.** `core/src/questions/sort.ts`: a message that tells to do a job at a printer is `action`; one that asks how is
  `at_printer`.
- [x] **The trial.** `tools/question-trial/commands.ts`, `questions.ts`: spool commands, and requests with no action.
- [x] **The pages.** `docs/user/{en,uk}/daily-work/chat-bot.md`.

## Review focus

1. The spool was taken by another printer between the question and the press: a new question, nothing written.
2. A person without `printers.maintain` never gets a card that heats.
3. The request that loads outlives the answer to the chat: it is not awaited there, and its failure is told.
4. A print starts between the card and the press: the printer is not heated by the bot.
