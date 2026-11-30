# Load test with 60 printers (P7)

Piece P7 of the public release plan (`docs/superpowers/plans/2026-11-29-public-release.md`): run the
server against 60 simulated printers with the scheduler on, measure it against the plan's limits, and
list what the later pieces of wave 2 should fix. One of the first farms to install the release has more
than 50 printers.

The night run did not happen: the owner chose to keep the laptop free that night. The numbers below
come from eight runs of 2 to 15 minutes on 30 November 2026; the tables are from the last one, the
baseline, whose numbers are saved next to this report for comparison. What only hours can show (memory
growth, chat volume over a whole working day and night, slow leaks) is not measured.

## How it was measured

`pnpm load:test` (`tools/load-test/run.ts`) does the whole run and cleans up after itself. The
baseline is one command, with every setting in `tools/load-test/presets/sixty-printers.json` (60
printers, the mix, 15 minutes, dark from minute 6 to 9, the phone at minutes 4 and 12, the caps below):

```bash
nice -n 19 pnpm load:test --preset sixty-printers --save docs/research/2026-11-30-load-test-60-printers.json
```

Before it: `nvm use` (Node 24), `pnpm install`, `pnpm build:web` (the phone measures the built web app),
and Docker with the `postgres:18` image and the Playwright image of the version in
`tools/package.json`. It needs systemd with cgroup v2 and the `cpu` and `memory` controllers delegated
to the user (`systemd-run --user --scope -p CPUQuota=100% true` must work). A run takes about 17
minutes.

To compare after a fix, run the same command with another `--save` file and put the two side by side.
[`2026-11-30-load-test-60-printers.json`](2026-11-30-load-test-60-printers.json) holds the baseline: the
resolved settings, the commit (`b49ad2c9`), the limits with what was measured, every minute's sample
(event loop, memory, CPU of the server and the bot, stream messages and bytes by type, printers online,
connection attempts while dark), stream traffic by type per minute, the phone measures with each tap,
chat messages per hour, database time per query kind, and the scheduler's decisions. Its `format` field
changes when its shape does. Every run also leaves the same file and its logs in
`.local-data/load-test/<start time>/`.

### The farm

- 60 printers from `planFleet(60)` (`packages/moonraker-sim/src/fleet.ts`): 36 printing prints of 1.5
  to 12 hours at staggered progress, 3 paused for a filament runout, 2 shut down with a lost MCU, 2
  unplugged, 2 with hardware trouble (a hot host board, an overheating stepper driver, low voltage)
  once an hour, and 15 free. Printing heaters waver by a few tenths of a degree every second, so each
  printing printer reports a change every second. Real Klipper reports temperatures more often than
  that, so the stream numbers below are a floor.
- One location, all printers in auto, the scheduler on, the cat toy plates of `tools/player-day` in
  the Day, Night and The rest queues. The 15 free printers got a start each within the first minute.
- The farm's time zone is chosen so the run starts at 14:00 farm time; people are at the farm from
  08:00 to 18:00. A simulated person goes when the farm calls a visit, clears every plate that waits
  and puts a new spool in each paused printer.
- The Google Chat bot runs against the fake Google Chat (`packages/ext-google-chat/src/fake-chat.ts`)
  with a group space ("Cat room") and the admin's direct chat linked, all settings at their defaults.
  No real chat or bot token is involved.
- `--dark-at-min 6 --dark-for-min 3` takes all 60 printers off the network for three minutes: every
  connection drops and every new one is cut (`MoonrakerSim.setOffline`).

### The machine and the caps

The laptop has 16 threads and 30 GB. The target server is 4 cores and 8 GB for everything, split like
this:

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
- Database time per query kind: `pg_stat_statements`, reset when measuring starts.
- What each chat gets: every message the bot posts or edits through the fake Chat API.
- The farm page on a phone: Chromium (Playwright image) at 390 × 844, touch, with CPU throttled 4×
  through the DevTools protocol. 4× is the slowdown Lighthouse uses to stand for a mid-range phone on
  a desktop-class CPU. The page loads, a tap opens the place with all 60 printers (on a phone they sit
  folded), it scrolls, opens a printer and comes back. Interaction time is the browser's Event Timing
  duration of each tap, from input to the next paint, the measure behind Interaction to Next Paint.

## Results against the limits

From the baseline run (`--preset sixty-printers`, run `2026-11-30T08-47-04-793Z`). The ranges in brackets
are the other two 15-minute runs.

| Limit | Measured | Verdict |
|---|---|---|
| Event loop delay p99 under 100 ms | 9.8 ms in the worst minute (11 to 17), 5.8 ms median; one 1.4 s stall in the first minute while 60 printers connected | within |
| Server memory under 1 GB | 544 MiB RSS at most (544 to 549), 259 MiB heap | within (over hours: not measured) |
| Farm page interaction under 200 ms on a phone | slowest tap 352 ms at minute 4, 264 ms at minute 12 (248 to 456) | over |
| No chat over 30 messages an hour by day | group space: 6 new messages in 15 minutes (24 an hour), 9 edits; direct chat: 1 | within, see finding 5 |

Other numbers from the same run:

- Server CPU: 0.07 cores on average (0.05 to 0.09). The bot: 0.01 cores, 98 MiB.
- `GET /api/printers` with 60 printers: 114 KiB.
- Phone: the page shows the farm's head after 1.7 to 2.5 s; the 60 tiles appear 0.6 to 1.4 s after
  the tap that opens them; the first load downloads 1.4 MB.

## Findings

### 1. The event stream sends each client 10 to 22 MiB a minute

With 60 printers, one signed-in web client gets per minute, by message type, on average over the
minutes the fleet was online:

| Type | Messages | Bytes | Each |
|---|---|---|---|
| `printer` | 5,277 (5,100 to 5,300 in other runs) | 10.3 MiB | about 2 KiB, the whole printer view |
| `visits` (the visit forecast) | 30 (up to 110 in a 6-minute run) | 2.8 MiB (up to 10.7) | about 100 KiB |

The total per minute ranged from 10 to 22 MiB. That is close to a gigabyte an hour for a phone on mobile data with the farm page open. `printer` is
throttled to two a second per printer (`THROTTLE_MS` in `packages/api/src/events.ts`), and a printing
printer's temperature changes all the time, so every printing printer hits the throttle. The forecast
is recomputed and sent again after printer updates, up to almost twice a second, and each copy
holds the whole forecast for 60 printers. The stream has no compression (no permessage-deflate).

### 2. The phone spends a quarter to over half of its time on the stream

With CPU throttled 4×, long tasks took 14 to 36 seconds of every minute on the farm page (31 and 36 in
the baseline), and the slowest tap took 248 to 456 ms against a limit of 200. The page itself loads in time; what makes taps
slow is the main thread being busy parsing and rendering the stream. Finding 1 is the cause, so the
farm page limit should be measured again once the stream is fixed, before any rendering work.

### 3. The bot reads the whole farm 12 to 29 times a minute

The Google Chat bot refreshes the day thread's head on every `visits` and `visit` message
(`packages/ext-google-chat/src/main.ts`, `onVisits`). Since those come up to twice a second, the
refresh runs back to back. Each refresh is six requests: `/api/printers` (114 KiB), `/api/visit`,
`/api/visits/forecast`, `/api/print-runs`, `/api/presence/calendar` and `/api/locations`. In 15
minutes the server answered 435 of each in the baseline (182 in an earlier run). The head message itself changed only a few times. The
Telegram bot was not run, but it wires its day thread the same way (`onVisits` in
`packages/ext-telegram/src/main.ts`), so it most likely loops too.

### 4. Every token request writes to the database

`update api_tokens set last_used_at` ran 3,206 times in the 15 baseline minutes (4,334 in an earlier
run), 7.5 ms each on the capped database: 24 of the 26 seconds of database time in the run, 93 %. Every request with an API token writes the
time it was used. The bot's refresh loop (finding 3) makes almost all of those requests. Everything
else the server asked of the database was below a millisecond per query on average.

### 5. A group chat gets each printer warning as its own message

In the direct chat, warnings that come close together are folded into one message ("2
notifications: …") by editing it. The group space gets one new message per printer and warning. With
hardware trouble once an hour on two printers the group got 24 new messages an hour, under the limit.
With the trouble every ten minutes (the first 15-minute run, `--trouble-cycle-min 10`), the group got
18 new messages in 15 minutes, about 72 an hour, and each warning that cleared came back as an edit.
One flapping sensor on two printers is enough to cross the limit; 60 printers make that more likely.

### 6. A whole location going dark is handled well

During the three dark minutes the stream dropped to about 120 messages a minute, the event loop stayed
under 2 ms p99, and each printer was tried about twice a minute once the backoff reached its 30-second
cap. When the printers came back, all 58 reachable ones were online within the minute; the event loop's
worst moment in that minute was 31 ms. Three minutes is shorter than the five minutes after which the
farm tells anyone, so no notice went out, as intended.

The test `packages/api/src/location-dark.e2e.test.ts` covers review focus 2 of the plan with 60
printers going dark together and the server's own reconnect timing: one `printers_unreachable` notice
for the location and none per printer, `GET /api/printers` answering in under 500 ms throughout, an
event loop p99 under 100 ms, at most four connection attempts per printer in six seconds, and one
`printers_reachable` when they return.

### 7. Startup with 60 printers stalls the event loop once

In the first minute of every run the event loop stalled for 1.3 to 2.5 s once, while 60 printers
connected and their state, files and history were read. It happens once per server start and the
limit is met over the minute, so it is listed for later.

## Fix list

| # | Fix | Finding | Piece |
|---|---|---|---|
| 1 | Send the visit forecast only when what it shows changes, at most every few seconds, or send what changed; 100 KiB twice a second per client is the biggest single cost | 1, 2, 3 | P8 |
| 2 | Printer updates: subscribe to the printers on screen (F57); send temperature-only changes at a lower rate than state changes; consider sending changed fields instead of the whole view | 1, 2 | P8 |
| 3 | permessage-deflate on `/api/events`; the messages are repetitive JSON | 1 | P8 |
| 4 | Measure the farm page on a phone again after 1 to 3; only then decide whether the tiles need cheaper rendering | 2 | P8 (its done criterion) |
| 5 | Bots: refresh the day thread on a timer or at most every 30 s instead of on every visit message, except for a danger; in both bots | 3 | new piece, S |
| 6 | A bot's refresh reads the farm in one request rather than six (12.4am) | 3 | P9 |
| 7 | Write `api_tokens.last_used_at` at most once a minute per token | 4 | new piece, S (or with P9, which touches the same request path) |
| 8 | Group chats: fold warnings that come close together into one message as direct chats do, and hold back a warning that clears and returns within minutes | 5 | P12 (notification routing) |
| 9 | Spread the first connection of many printers over a few seconds at startup | 7 | later |

F64 (the camera light's extra settings request, P10) was not exercised: the simulated fleet has no
lights or cameras. For P11 (filters on the farm page): the page loads all printers in one 114 KiB
request, which is fine at 60; the cost is in the stream, so the subscription of fix 2 should follow the
filter, and a filtered page should subscribe only to the printers it shows.

## Limits

The plan's limits look reasonable. 200 ms is the Event Timing threshold browsers call good for
Interaction to Next Paint. 30 messages an hour is generous for a group if the bot folds what comes
together. The memory limit is far from reached at 60 printers, but without a run of several hours
there is no evidence about growth.

## Not measured

- A night run of several hours: memory over time, a whole day's and night's chat traffic.
- The Telegram bot (only the Google Chat bot ran).
- Lights, cameras and Spoolman, which the fleet does not simulate.
- A real phone; the throttled Chromium stands in for one.
- Several web clients at once: the stream's cost is per client, so the server's share grows with each
  open farm page.
