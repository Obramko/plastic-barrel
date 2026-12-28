# Writing an outside scheduler

A farm walks each ready printer's queues in their order. The first queue with a plate the printer may
start now is handed to that queue's scheduler, which picks the row and the plate. The simple player is
the scheduler of every queue at first. An outside scheduler is a program of your own that runs anywhere
it can reach the farm's API and picks plates for the queues a person gives it. The design is in
`docs/superpowers/specs/2026-11-23-scheduler-rethink-design.md`, section 11.6.

`examples/longest-plate-first` is a complete one in about 200 lines, with no dependencies beyond
Node 24. Read it beside this page.

## What the farm promises and what it does not

- The server checks every answer on the farm as it is at that moment, as it checks the player's: the
  printer still waits, the row lies in a queue the printer was handed and still needs parts, the plate
  fits the printer's profile and tags, its loaded spool meets the row's colour rule and is of the
  plate's material, no print block
  covers the print, the plate passes the queue's conditions, and nothing of it is paused: the queue,
  the row, a part it makes, or its order's product. A start that fails is dropped and
  logged with the reason. You cannot start anything the farm would refuse.
- Groups and the order of rows are a person's advice. The player follows them; your scheduler may not.
- A printer waits for your answer for as long as it takes. Nothing falls back to the player. The
  **Farm** page says which printers wait for which scheduler and since when, so a person can give the
  queue to another scheduler.
- While auto starts are off nothing runs and nothing is asked.

## 1. A token and a registration

Create an API token on your account page with the permission `scheduler.decide`. It lets the token
register, read its requests and answer them, and nothing else. Add `printers.view`, `queues.view` or
others if your scheduler should read more of the farm.

Register once at start, with an id of lower case letters, digits and dashes:

```http
PUT /api/schedulers/longest-plate-first
Authorization: Bearer pb_…

{ "name": "Longest plate first", "imagines": true }
```

The id stays with the token that registered it. Another token gets `409 scheduler_taken` until the first
one is revoked. `imagines` says whether you answer imagined situations (step 4).

A person then picks your scheduler for a queue under the queue's menu, **Scheduler**.

## 2. Requests

When printers reach one of your queues, the server opens a decision request for you and sends this on
the event stream (`GET /api/events`, a WebSocket with the same bearer token):

```json
{ "type": "scheduler_request", "schedulerId": "longest-plate-first", "requestId": "…", "printerIds": ["…"] }
```

Read the request with its input:

```http
GET /api/scheduler/request
```

The answer is `{ "request": null }` when no printer waits for you. Otherwise it holds the request's id,
its printers and `input`: the time, each printer with the queues it was handed (`queueIds`), what the
farm passed before them (`walked`), its print blocks, its spool and, under `candidates`, every plate of
those queues with `refusal: null` when the printer may start it now, or the reason it may not. `queues`,
`plates`, `orders` and `locations` hold the rest. Every object has its id, so you can read more through
the API.

Read the request now and then besides listening, as the example does every 30 seconds: a missed message
or a restart then costs at most one interval. A request stays open while its printers wait. A run of
the farm that finds other printers waiting, or changed queues, presence or blocks, replaces it; an
answer to a replaced request still counts for the printers that still wait.

## 3. Answers

```http
POST /api/scheduler/decisions

{
  "requestId": "…",
  "decisions": [
    { "printerId": "…", "kind": "start", "rowId": "…", "plateId": "…",
      "sentence": "Whiskers takes Scratching post base: at 7 h 10 min, the longest plate it may start now." },
    { "printerId": "…", "kind": "nothing", "sentence": "Mittens waits for the night." }
  ]
}
```

Every decision carries one sentence for people. The farm shows it as you wrote it, in the decision log
and beside the printer. The server fills in the rest: the row's queue and order, the version it prints,
when the print begins and ends, and whether it waits for a person to confirm the start.

`nothing` sends the printer on to its next queue, which may belong to another scheduler. For the next
minute the farm does not ask you about that printer and queue again.

The answer tells you what happened to each decision:

| `outcome` | Meaning |
|---|---|
| `started` | The farm started it. |
| `waiting` | It waits for a person to confirm (a filament change at a pause, a filament profile without links or without one to the loaded filament, a block that asks for one). You are asked about the printer again; answer the same plate and the confirmed start goes ahead. A plate whose filament needs a person is not among the candidates and has the refusal `filament`: the printer stands still while it waits, so name it only when there is nothing else. |
| `walked_on` | You said nothing; the printer walks on. |
| `dropped` | Refused, with `reason`: `off`, `not_waiting`, `wrong_queue`, `row_gone`, `row_mismatch`, `row_done`, `row_closed`, `no_fit`, `colour`, `print_blocked`, `conditions`, `paused` or a start check's code. `colour` also stands for a loaded spool of another material than the plate was sliced for; `other_material` says the same when the spool changed after your answer. |

## 4. Imagined situations and the forecast

The time bars, the queue ends, **Next** on the tiles and **Next from the queues** in the print dialog
need to know what you would pick before it happens. With `imagines: true` the farm asks you:

```json
{ "type": "scheduler_imagine", "schedulerId": "longest-plate-first", "batchId": "…", "count": 12 }
```

```http
GET /api/scheduler/imagine/{batchId}
POST /api/scheduler/imagine/{batchId}

{ "answers": [ { "key": "…", "kind": "start", "rowId": "…", "plateId": "…", "sentence": "…" } ] }
```

Each situation has a `key`, a printer and an `input` shaped like a request's, for a moment ahead as the
forecast has played the farm so far. Answer it exactly as you would answer a request; nothing starts.
The forecast plays your answers, finds the next situations and asks again, in rounds, for the first two
days ahead, until no new situation comes up or ten seconds have passed. The rest of the forecast takes
your queues in list order, and the time bars mark those plates. A single question for the print dialog
or a tile waits ten seconds.

Answers are kept by key, so the same situation is not asked twice.

## Run the example against the simulator

```bash
pnpm dev:sim
```

```bash
pnpm dev:server
```

Create a token with `scheduler.decide`, then:

```bash
PB_URL=http://127.0.0.1:18080 PB_TOKEN=pb_… node examples/longest-plate-first/src/main.ts
```

Give a queue to **Longest plate first** under its menu, switch its printers to **Auto** (a new printer
starts in **Manual**), turn auto starts on, and watch the decision log.
`packages/api/src/outside-scheduler.e2e.test.ts` drives the same steps against simulated printers.
