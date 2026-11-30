# Load test with 60 printers (P7)

Piece P7 of the public release plan (`docs/superpowers/plans/2026-11-29-public-release.md`): run the
server against 60 simulated printers with the scheduler on, measure it against the plan's limits, and
list what the later pieces of wave 2 should fix. One of the first farms to install the release has more
than 50 printers.

This is a short run. The numbers come from one run of 90 minutes on 30 November 2026, all of it in
the farm's working hours, with the location dark for ten minutes in the middle. Shorter runs of 2 to
16 minutes the same day built the tooling and checked single findings; where their numbers differ from
the long run, the range is given. The night run comes later, after P8, as the comparison run. What it
may still show that 90 minutes cannot:

- slow leaks: the server's memory held level for 90 minutes, but the bot's grew (finding 8);
- tables that grow with time: notifications, print runs, decisions, chat messages, and the dead rows
  that frequent updates leave behind (finding 4);
- a whole working day and night of chat: the morning report, the evening, quiet hours, and how many
  messages a group gets across the day rather than in one afternoon hour;
- prints that end at night and wait for the morning visit, and the night queue at work.

## How to run it

`pnpm load:test` (`tools/load-test/run.ts`) does the whole run and cleans up after itself: it stops
after the set time, also on Ctrl+C, and removes its database container, its files and its scopes. Each
preset in `tools/load-test/presets/` keeps every setting of a run, so one command repeats it.

The run this report is built on:

```bash
nice -n 19 pnpm load:test --preset sixty-printers-90-minutes --save docs/research/2026-11-30-load-test-60-printers-90-minutes.json
```

The 15-minute baseline, shorter, for quick comparisons:

```bash
nice -n 19 pnpm load:test --preset sixty-printers --save docs/research/2026-11-30-load-test-60-printers.json
```

Before either: `nvm use` (Node 24), `pnpm install`, `pnpm build:web` (the phone measures the built web
app), and Docker with the `postgres:18` image and the Playwright image of the version in
`tools/package.json`. The caps need systemd with cgroup v2 and the `cpu` and `memory` controllers
delegated to the user (`systemd-run --user --scope -p CPUQuota=100% true` must work). Any option on
the command line (`--minutes`, `--dark-at-min`, `--phone-at-min` and others in `run.ts`) changes one
setting of the preset for that run.

### Comparing runs

`--save` writes the run's numbers to a JSON file; every run also leaves the same file, `result.json`,
with its logs in `.local-data/load-test/<start time>/`. The two runs of this report are saved next to it:
[`2026-11-30-load-test-60-printers-90-minutes.json`](2026-11-30-load-test-60-printers-90-minutes.json)
(commit `600ef628`) and [`2026-11-30-load-test-60-printers.json`](2026-11-30-load-test-60-printers.json)
(the 15-minute baseline, commit `b49ad2c9`). Each holds the resolved settings, the commit, the command,
the limits with what was measured, every minute's sample (event loop, memory and CPU of the server and
the bot, stream messages and bytes by type, printers online, connection attempts while dark), stream
traffic by type per minute, the phone measures with each tap, chat messages per hour, database time per
query kind, table sizes at the start and the end (90-minute run only), and the scheduler's decisions.
Its `format` field changes when its shape does. A run after a fix compares field by field against the
run with the same preset.

## The setup

### The farm

- 60 printers from `planFleet(60)` (`packages/moonraker-sim/src/fleet.ts`): 36 printing prints of 1.5
  to 12 hours at staggered progress, 3 paused for a filament runout, 2 shut down with a lost MCU, 2
  unplugged, 2 with hardware trouble (a hot host board, an overheating stepper driver, low voltage)
  once an hour, and 15 free. Printing heaters waver by a few tenths of a degree every second, so each
  printing printer reports a change every second. Real Klipper reports temperatures more often than
  that, so the stream numbers below are a floor.
- One location, all printers in auto, the scheduler on, the cat toy plates of `tools/player-day` in
  the Day, Night and The rest queues. The 15 free printers got a start each within the first minute;
  in 90 minutes 13 prints ended and the scheduler started 17.
- The farm's time zone is chosen so the run starts at 14:00 farm time; people are at the farm from
  08:00 to 18:00, so the whole 90-minute run is daytime. A simulated person goes when the farm calls a
  visit, clears every plate that waits and puts a new spool in each paused printer. They do not answer
  "check the printer" (finding 6).
- The Google Chat bot runs against the fake Google Chat (`packages/ext-google-chat/src/fake-chat.ts`)
  with a group space ("Cat room") and the admin's direct chat linked, all settings at their defaults.
  No real chat or bot token is involved.
- From minute 40 to 50 all 60 printers are off the network: every connection drops and every new one is
  cut (`MoonrakerSim.setOffline`).

### The machine and the caps

The laptop has 16 threads and 30 GB, and its owner worked on it during the run. The target server is 4
cores and 8 GB for everything, split like this:

| Part | Cap | How |
|---|---|---|
| Server (`packages/api/src/main.ts`) | 2.5 cores, 5.5 GiB | `systemd-run --user --scope -p CPUQuota=250% -p MemoryMax=5632M` |
| Google Chat bot | 0.5 cores, 512 MiB | the same, its own scope |
| PostgreSQL 18 | 1 core, 2 GiB | its own container, `docker run --cpus 1 --memory 2g` |

The simulators, the measuring script and the phone browser ran outside the caps at `nice -n 19`.

### What is recorded

- Every minute, from the server's health view (`GET /api/system/health`): event loop delay p99 and max
  over the minute, RSS and heap; from cgroup v2: CPU time and memory of the server's and the bot's
  scopes; from a WebSocket client on `/api/events` signed in as the admin, as the farm page is: the
  stream's messages and bytes, by message type.
- Database time per query kind: `pg_stat_statements`, reset when measuring starts. Table rows and sizes
  from `pg_stat_user_tables` at the start and the end.
- What each chat gets: every message the bot posts or edits through the fake Chat API.
- The farm page on a phone: Chromium (Playwright image) at 390 × 844, touch, with CPU throttled 4×
  through the DevTools protocol. 4× is the slowdown Lighthouse uses to stand for a mid-range phone on
  a desktop-class CPU. The page loads, a tap opens the place with all 60 printers (on a phone they sit
  folded), it scrolls, opens a printer and comes back. Interaction time is the browser's Event Timing
  duration of each tap, from input to the next paint, the measure behind Interaction to Next Paint.

## Results against the limits

From the 90-minute run (`2026-11-30T09-06-59-019Z`). The ranges in brackets are the shorter runs.

| Limit | Measured | Verdict |
|---|---|---|
| Event loop delay p99 under 100 ms | 7.9 ms in the worst minute (up to 17), 5.7 ms median; one 1.1 s stall in the first minute while 60 printers connected | within |
| Server memory under 1 GB | 542 MiB RSS at most (up to 549); heap level at about 150 MiB from start to end | within |
| Farm page interaction under 200 ms on a phone | slowest tap 256 ms at minutes 5 and 35 (248 to 456); 224 ms with 56 printers waiting for a check after an outage | over |
| No chat over 30 messages an hour by day | group space: 13 new messages in the first hour, 4 in the last half hour, with 64 edits; direct chat: 7 new | within, see finding 5 |

Other numbers from the same run:

- Server CPU: 0.05 cores on average (up to 0.09). The bot: 0.007 cores.
- `GET /api/printers` with 60 printers: 114 KiB.
- Phone: the page shows the farm's head after 1.6 to 1.7 s (up to 3.0); the 60 tiles appear 0.6 s after
  the tap that opens them (up to 1.4); the first load downloads 1.4 MB.

## Findings

### 1. The event stream sends each client about 10 MiB a minute

With 60 printers, one signed-in web client gets per minute, by message type, on average over the
minutes the fleet was online:

| Type | Messages | Bytes | Each |
|---|---|---|---|
| `printer` | 4,922 (up to 5,300) | 10.2 MiB | about 2 KiB, the whole printer view |
| `visits` (the visit forecast) | 9 (30 in the baseline, up to 110 in a 6-minute run) | 0.9 MiB (up to 10.7) | about 100 KiB |

That is over 600 MiB an hour for a phone on mobile data with the farm page open, and up to twice that
when the forecast churns. `printer` is throttled to two a second per printer (`THROTTLE_MS` in
`packages/api/src/events.ts`), and a printing printer's temperature changes all the time, so every
printing printer hits the throttle. The forecast is recomputed and sent again after printer updates,
and each copy holds the whole forecast for 60 printers; how often it goes out varies from run to run.
The stream has no compression (no permessage-deflate).

### 2. The phone spends a fifth to half of its time on the stream

With CPU throttled 4×, long tasks took 13.5 to 13.7 seconds of every minute on the farm page in the
long run (14 to 36 in the shorter runs), and the slowest tap took 256 ms against a limit of 200. The
page itself loads in time; what makes taps slow is the main thread being busy parsing and rendering the
stream. Finding 1 is the cause, so the farm page limit should be measured again once the stream is
fixed, before any rendering work.

### 3. The bot reads the whole farm 12 to 29 times a minute

The Google Chat bot refreshes the day thread's head on every `visits` and `visit` message
(`packages/ext-google-chat/src/main.ts`, `onVisits`), so the refresh runs back to back. Each refresh is
six requests: `/api/printers` (114 KiB), `/api/visit`, `/api/visits/forecast`, `/api/print-runs`,
`/api/presence/calendar` and `/api/locations`. In the 15-minute baseline the server answered 435 of
each; the head message itself changed only a few times. The Telegram bot was not run, but it wires its
day thread the same way (`onVisits` in `packages/ext-telegram/src/main.ts`), so it most likely loops
too.

### 4. Every token request writes to the database

`update api_tokens set last_used_at` ran 7,539 times in 90 minutes, 8.3 ms each on the capped
database: 63 of the 69 seconds of database time in the run, 90 %. Every request with an API token
writes the time it was used, and the bot's refresh loop (finding 3) makes almost all of those requests.
The one-row `api_tokens` table grew from 48 to 192 KiB of dead row versions in the run; over a night it
keeps the autovacuum busy for nothing. Everything else the server asked of the database was below a
millisecond per query on average, apart from the health view's table sizes (8 ms, once a minute, asked
by the measuring script).

### 5. A group chat gets each printer warning as its own message

In the direct chat, warnings that come close together are folded into one message ("2
notifications: …") by editing it. The group space gets one new message per printer and warning. With
hardware trouble once an hour on two printers the group got 13 new messages in the first hour, under the
limit. With the trouble every ten minutes (a shorter run with `--trouble-cycle-min 10`), the group got
18 new messages in 15 minutes, about 72 an hour, and each warning that cleared came back as an edit. One
flapping sensor on two printers is enough to cross the limit; 60 printers make that more likely. The
group also got 64 edits in 90 minutes, most of them the day thread's head; edits do not ring a phone,
but each is a Chat API call.

### 6. After a ten-minute outage every printing printer asks for a person

The outage itself is handled well. During the ten dark minutes the stream dropped to about 120
messages a minute and the event loop stayed under 2 ms p99. Each printer was tried about 2.4 times a
minute once the backoff reached its 30-second cap (1,414 attempts in ten minutes for 58 printers). When
the printers came back all 58 were online within the minute, and the event loop's worst moment in that
minute was 22 ms. The chats got one "printers unreachable" notice for the location and one "back"
notice, nothing per printer.

What follows is the problem. The outage was as long as the link loss a printing printer may have
before the farm asks someone to check it (ten minutes by default), so all 56 printers that were printing
latched "needs check" and stayed so: the simulated person clears plates but does not check printers.
The farm page then lists every one of them twice, in the next visit ("Time to go", 56 lines of "Check
the printer") and under "Needs you", and on a phone the page grew to about 13,000 CSS pixels.
The phone measures at minutes 60 and 85 failed on a selector of the measuring script, fixed since. A
separate 16-minute run with the same ten-minute outage (`--preset sixty-printers --minutes 16
--dark-at-min 2 --dark-for-min 10 --phone-at-min 14`, run `2026-11-30T10-38-21-401Z`) measured the page in
that state: its head showed in 1.7 s and its slowest tap took 224 ms, so the long page costs scrolling
more than speed. A person back from a power cut sees 56 separate tasks for one cause.

The test `packages/api/src/location-dark.e2e.test.ts` covers review focus 2 of the plan with 60
printers going dark together and the server's own reconnect timing: one `printers_unreachable` notice
for the location and none per printer, `GET /api/printers` answering in under 500 ms throughout, an
event loop p99 under 100 ms, at most four connection attempts per printer in six seconds, and one
`printers_reachable` when they return.

### 7. Startup with 60 printers stalls the event loop once

In the first minute of every run the event loop stalled for 1.1 to 2.5 s once, while 60 printers
connected and their state, files and history were read. It happens once per server start and the limit
is met over the minute, so it is listed for later.

### 8. The bot's memory grew through the run

The server's heap stayed at about 150 MiB from the first ten minutes to the last. The bot's control
group grew from 89 MiB in the first ten minutes to 149 MiB in the last ten, faster after the outage. 90
minutes cannot tell a leak from a cache filling up; the night run will.

## Fix list

| # | Fix | Finding | Piece |
|---|---|---|---|
| 1 | Printer updates: subscribe to the printers on screen (F57); send temperature-only changes at a lower rate than state changes; consider sending changed fields instead of the whole view | 1, 2 | P8 |
| 2 | Send the visit forecast only when what it shows changes, at most every few seconds, or send what changed | 1, 2, 3 | P8 |
| 3 | permessage-deflate on `/api/events`; the messages are repetitive JSON | 1 | P8 |
| 4 | Measure the farm page on a phone again after 1 to 3; only then decide whether the tiles need cheaper rendering | 2 | P8 (its done criterion) |
| 5 | Bots: refresh the day thread on a timer or at most every 30 s instead of on every visit message, except for a danger; in both bots | 3 | new piece, S |
| 6 | A bot's refresh reads the farm in one request rather than six (12.4am) | 3 | P9 |
| 7 | Write `api_tokens.last_used_at` at most once a minute per token | 4 | new piece, S (or with P9, which touches the same request path) |
| 8 | Group chats: fold warnings that come close together into one message as direct chats do, and hold back a warning that clears and returns within minutes | 5 | P12 (notification routing) |
| 9 | After a location outage, show the printers to check as one item with one action ("56 printers to check after the outage at 14:47"), on the farm page and in the visit | 6 | P11 (the farm page) or a new piece, M |
| 10 | Spread the first connection of many printers over a few seconds at startup | 7 | later |
| 11 | Watch the bot's memory in the night run; look for what it keeps per message or per chat if it keeps growing | 8 | the night run after P8 |

F64 (the camera light's extra settings request, P10) was not exercised: the simulated fleet has no
lights or cameras. For P11 (filters on the farm page): the page loads all printers in one 114 KiB
request, which is fine at 60; the cost is in the stream, so the subscription of fix 1 should follow the
filter, and a filtered page should subscribe only to the printers it shows. Fix 9 changes the same page.

## Limits

The plan's limits look reasonable. 200 ms is the Event Timing threshold browsers call good for
Interaction to Next Paint. 30 messages an hour is generous for a group if the bot folds what comes
together. The memory limit is far from reached at 60 printers.

## Not measured

- A night: see the list at the top.
- The Telegram bot (only the Google Chat bot ran).
- Lights, cameras and Spoolman, which the fleet does not simulate.
- A real phone; the throttled Chromium stands in for one.
- Several web clients at once: the stream's cost is per client, so the server's share grows with each
  open farm page.
- A person answering "check the printer"; the simulated person only clears plates and changes spools.
