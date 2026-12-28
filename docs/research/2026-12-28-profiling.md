# Profile of the server and the web app

Where the server and the web app spend their time on a farm of 6 to 60 printers, what could be won and
how. Measured on 28 December 2026 at commit `8b166616b`. No product code changed; the trial edits below
ran on copies outside the repository.

The numbers are small. At seven printers the slowest answers take a little over half a second, and the
event loop keeps answering. One place is worth fixing first: the scheduler's forecast repeats the same
filament checks and does not reuse a forecast it already has. Two small edits cut that work by more
than half. WebAssembly or Rust is not justified anywhere.

## Findings

CPU is given as time on one core of the test laptop. Costs and gains are measured unless the row says
otherwise.

| # | Place | Cost now, and when | Does a person notice | Possible gain | How | Effort |
|---|---|---|---|---|---|---|
| 1 | Filament checks inside the forecast (`lotMatches`, `misfits`) | A month's forecast takes 0.53 to 0.66 s at 7 printers and 4.9 to 6.7 s at 60. It is played when a page or the queue list asks for it. Shorter ones follow every print end and cleared plate | At 7 printers barely; at 60 the queue list answers after 5 s | 0.25 to 0.38 s and 1.9 to 2.0 s | Build the filament index once; remember the answer per printer, row and plate within one snapshot | small |
| 2 | The forecast is not reused | In the test every request played it again, also identical ones in the same second | As row 1 | A repeat within the same minute: 0.5 s to 0.05 s | Make the cache key independent of the order in which queues were read | small |
| 3 | Logo animation in the browser | About 5 % of a core on every open computer page while something prints | No; it costs battery and heat | Down to 0.2 to 0.3 % on the farm and queue pages | Animate `transform` instead of `width`, on layers the browser can move without layout | small |
| 4 | Server start | About 8 s until it listens, 3.1 s of it compiling route schemas in one stretch | Only during an update | Up to about 3 s off the start; not measured | Compile a route's schemas on first use, as the tests already do | small, with a trade-off |
| 5 | Printer updates compared for the event stream (`stateKey`) | 0.5 to 1 % of a core with 6 printers printing, also when no client is connected | No | At most that; estimated from the profile | Skip it while nobody listens | small |
| 6 | Compression of uploaded G-code at a high level | 5.4 s of CPU for 100 MB at level 9, 0.8 s at the default level 3 | An upload of 100 MB takes 4.6 s at level 9 | About 4.6 s of CPU per 100 MB; files 13 % larger | A farm setting, no code | none |

Rows 1 and 2 belong together: they touch the same forecast and were also measured together. Rows 3 to 6
are optional.

## Is there a place for Rust or WebAssembly

No. Two places do enough plain computation to be candidates.

The forecast is the larger one. About half of its time at 7 printers and two thirds at 60 was the
repeated work of row 1, so the simple cure comes first. What remains is 0.3 s for a month at 7 printers
and 1.9 s at 60, computed in slices of 10 ms that let other work through. A module would need the
queues, plates, orders, printers and presence copied in. Turning that input into text and hashing it
takes about 1 ms per forecast today, so the copying itself would probably be cheap. The code is the
obstacle: `packages/core/src/player` is 3400 lines, and it calls back into filament rules, print blocks
and visit planning, which would have to move too or be called across the boundary for every plate. A
module could save at most part of those 1.9 s at 60 printers; how much was not measured.

Reading G-code is the other one. The reader takes 350 to 390 ms for 100 MB (3.4 million lines), and
splitting the lines through `readline` is 300 to 325 ms of that. Splitting each chunk of text in plain
JavaScript takes 114 to 120 ms. Looking at every byte in JavaScript takes 103 to 110 ms, and reading
the file from disk alone 33 to 55 ms. So a module could win at most about 80 ms per 100 MB over the
plain version. Compression costs more than the reader, and it already runs in native code on other
threads.

## What causes the bursts

A quiet farm costs little. With six printers printing, the scheduler off and no client connected the
server used 2.8 % of a core. With the scheduler on it used 3.9 %. With a page standing open it was 5.7
to 6.0 %, about the same for the farm, queue, print schedule and calendar pages. An earlier run of 50 s
with three farm pages open gave 3.2 %, so shares this small vary by a few points between runs.

The bursts come from the forecast:

- once a minute the scheduler looks at the farm: 0.3 to 0.5 s of CPU, forecast included when a page
  shows it;
- a print that ends, a cleared plate or a started print: 0.7 to 2.2 s, spread over two to four
  seconds;
- opening the farm page, the queues, the print schedule or a printer page: 1.0 to 1.9 s, of which the
  forecast is 0.5 to 0.7 s.

In a run of ten minutes with seven prints ending about a minute apart, each cleared by a person, 27
seconds held 43 % of all the CPU time. This is how the main thread's time split:

| | Quiet seconds (574 s) | Burst seconds (27 s) |
|---|---|---|
| Busy time | 21.4 s | 15.9 s |
| Our code | 46 % | 77 % |
| Runtime and system calls | 32 % | 2 % |
| Garbage collection | 3 % | 5 % |
| Database client | 6 % | 7 % |

Inside "our code" the burst seconds are almost all forecast: colour rules 16 %, walking the queues 14
%, filament fit 8 %, order needs 7 %. Checking and writing responses is under 1 % once each route has
answered for the first time.

The camera relay did not show: one, three and six streams at 1.4 to 8.2 MB/s, or three viewers of one
camera, left the server at 4.0 to 6.5 % in no order of streams.

### Why six real printers cost more than sixty simulated ones

The load test of 30 November measured 5 % of a core on average with 60 printers, and a real farm of six
measured about 10 %. Three differences were visible:

- Real Moonraker sends about four updates a second for a printing printer. The load test's printers
  sent one.
- Forecast time depends on the catalogue more than on the number of printers. The index of row 1 is
  rebuilt for each check, so it grows with the farm's filaments: five print ends cost 2.5 s of forecast
  with 20 filaments and 3.7 s with 50.
- The load test had 13 print ends in 90 minutes and one person. On a working farm people open pages,
  and each opening costs a second or more.

The 10 % is the average of the farm's own CPU counter over 4.7 hours. We did not profile that farm, so
this explains the direction and does not add up to its 10 %.

## Details

### 1. Filament checks inside the forecast

The forecast plays the scheduler forward and asks, for each free printer, row and plate, whether the
filament on the printer suits the row. `lotMatches` in `packages/core/src/production/colour-rules.ts`
builds a map of every Spoolman filament on each call. `misfits` in `packages/api/src/player-input.ts`
works the whole answer out again each time, although nothing it depends on changes within a snapshot.

The trial kept one map per filament list and remembered `misfits` by row and plate. The same request
before and after, in ms of wall time:

| Request | 7 printers, now | 7, trial | 60 printers, now | 60, trial |
|---|---|---|---|---|
| `GET /api/locations/:id/queues` | 655 | 375 | 5171 | 1906 |
| `GET /api/locations/:id/time-bars` | 531 to 572 | 254 to 337 | 4877 to 6738 | 1886 to 1972 |

The answers had the same length. Five print ends with their plates cleared, 50 filaments: 3.7 s of
forecast became 1.7 s, and 1.4 s with row 2 added. The 302 unit tests around the forecast, the colour
rules and the filament fit pass on the trial copies; one test file that needs a database did not run.

With 60 printers and a page open, one stretch of forecast kept the main thread busy for almost eight
seconds. The slices worked: the event loop delay stayed at 12 ms p99 and 34 ms at most.

### 2. The forecast is not reused

`ForecastRunner` keeps the last 16 forecasts by a key of everything they read, with times counted to
the minute. In the test two identical requests in a row got different keys. The only difference was the
order of `queues` and `groupPick`: `PlayerInputs.snapshot` fills the map of queues as the database
answers for each printer, and the key lists a map in the order it was filled.

With the map's entries sorted in the key, repeated requests within a minute took 51 to 94 ms. A fix
could sort them in the snapshot instead, which also keeps the order the scheduler sees stable.

### 3. Logo animation

The top layer of the logo prints in a four second loop while any printer prints. It animates the
`width` of an SVG rectangle, so the browser lays out and paints the logo 60 times a second:

| Page, standing open | As it is | Animations cancelled |
|---|---|---|
| Farm | 51 ms/s | 3 ms/s |
| Queues | 57 ms/s | 2 ms/s |
| Printer page | 204 ms/s | 137 ms/s |

On a phone the logo is not on these pages and the cost is absent. The kiosk shows the same logo in its
header and on its screen saver. We did not measure it on a kiosk's own hardware, where the share is
likely larger. The browser ran without a graphics card, which makes painting dearer than on a real
computer.

### 4. Server start

The start took about 8 s with 7 printers, and its longest stretch was 3.25 s. With 60 printers that
stretch was 3.12 s, so it does not grow with the printers. It is Fastify compiling the schemas of every
route: about 2.1 s for writing responses and 1.0 s for checking requests. Loading the modules takes
another 1.7 s. All of it happens before the server listens. With 60 printers, connecting and reading
them took about 15 s more without a stall over 100 ms.

The load test report put its start stall of 1.1 to 2.5 s down to connecting printers (finding 7). This
profile points at the schemas instead.

`buildApp` can compile a schema on first use, and the test servers do. In production the cost would
move to the first request of each route, and a schema that does not compile would show up then instead
of at the start. Part of this happens today: the first answer of a route with alternatives in its
schema compiled a validator for about 0.2 s, the longest event loop stall seen after the start.

### 5. Printer updates

For every update of a printer the event stream turns the whole printer into text to see whether
anything besides its readings changed. It does so before it looks for connected clients.

### 6. Files

Uploads through `POST /api/uploads`, with a second client asking for `/api/health` all the while:

| G-code | Upload | Slowest other request |
|---|---|---|
| 20 MB | 1.0 s | 16 ms |
| 100 MB | 4.6 s | 36 ms |
| 300 MB | 17.0 s | 52 ms |

Hashing takes 68 ms per 100 MB. Compression is most of the rest, on another thread, and the farm copied
for this test uses level 9. For the same 100 MB file:

| Level | Time | Size |
|---|---|---|
| 1 | 0.75 s | 37.4 MB |
| 3 (default) | 0.74 s | 37.0 MB |
| 6 | 2.0 s | 34.3 MB |
| 9 | 5.5 s | 32.7 MB |

A 3MF project of 114 MB with a 300 MB model inside was read in about 1.0 s, with the event loop never
held for more than 3 ms.

### Pages

One load each, after a warm-up of the server. The phone is a 390 px screen with the CPU slowed four
times. "Content" is the largest contentful paint, "longest" the longest single task.

| Page | Computer: content | Phone: content | Phone: longest |
|---|---|---|---|
| Farm | 0.7 s | 1.1 s | 187 ms |
| Queues | 1.2 s | 1.5 s | 88 ms |
| Plates | 0.6 s | 1.1 s | 140 ms |
| Print schedule | 1.7 s | 2.9 s | 246 ms |
| Printer page | 0.8 s | 2.4 s | 297 ms |
| Orders | 0.6 s | 1.2 s | 132 ms |
| Filaments | 0.6 s | 1.2 s | 127 ms |
| Decision log | 0.6 s | 1.0 s | 236 ms |
| Notifications | 0.7 s | 1.1 s | 172 ms |

The queue and print schedule pages wait for the forecast, so rows 1 and 2 should show there. We did not
time the pages with the trial edits. The printer page is the heaviest to keep open, 0.28 to 0.34 s of
work a second on the slowed phone, mostly with the camera picture and the temperatures. No finding came
out of it.

### Looked at and left alone

- The database. Counting the runs of queue rows and orders took 8.8 s of PostgreSQL time in 11 busy
  minutes (1506 queries), about 1.3 % of a core. Reusing the forecast does not remove these reads.
- The estimate of when a spool runs out: one burst of 59 ms.
- Memory. The process stood at 545 to 740 MB with 150 to 290 MB of heap in use, and short runs show no
  trend.
- `decide`, one round of the scheduler: 1.1 ms for 100 printers in `tools/player-bench`.

## How it was measured

The database was a restored copy of a working farm's, with every address, key and outside service
removed, in containers that had only a loopback network. Printers, Spoolman, cameras and Telegram were
simulated. Six printers printed and reported four times a second; the 60 printer runs added 54 copies
of them that stood idle. The Spoolman simulator had 20 filaments in the first runs and 50 in all
comparisons, unless a number says otherwise.

- CPU shares without a profiler come from the thread times in `/proc`, over 25 to 60 s.
- Splits come from the V8 sampling profiler at 0.2 to 1 ms. It adds CPU of its own, so the shares above
  come from runs without it where both exist.
- Each comparison started from the same copy of the database. Request times are single requests, one to
  three per version.
- Event loop delay is `monitorEventLoopDelay` at 5 ms. Database times are from `pg_stat_statements`.
- Pages ran in headless Chromium through the DevTools protocol.
- The laptop has 16 threads and was in use. Everything ran at the lowest priority, the server with two
  cores. The load average was 1 to 7, and another session's Docker check ran during the first start
  measurement.

Real prints move their estimated end, and each move can bring a new forecast. In 300 recorded print
curves the end moved to another minute in 5 % of the minutes looked at, with the filament used standing
in for progress. The forecast is played anew each minute anyway, so this adds little.

## Not checked

- The real farm and its hardware. Its processor may be slower than the laptop.
- A paired kiosk, on a Raspberry Pi or in the simulation.
- 60 printers all printing, and the pages with 60 printers.
- Heap snapshots, and memory over hours.
- Attaching a 3MF project through the server; only its reading was timed.
- The Google Chat bot. The Telegram bot was connected in the busy run.
- Production start with schemas compiled on first use.
- Layout search for filling a bed, which was being built at the time.
