# Scheduler simulation

Two ways to run the scheduler engine of `@plastic-barrel/core` outside the server:

- `sim.ts` plays made-up farms through it and prints the metrics of main spec 8.5: idle
  printer-hours, visits, missed deadlines, power peaks.
- `replay.ts` replays a real farm's print history (main spec 8.6). For every start a person made,
  in the manager or on the printer itself, it shows what the engine would have started at that
  moment and why the two differ.

Run the replay again after any change to the engine and compare the report with the last one.

## Synthetic farms

```bash
node tools/scheduler-sim/sim.ts
```

`--explain` also prints every decision of the last run. The farms are in `scenario.ts`.

## Replaying a farm's history

The replay reads the farm's database. Use a restored copy, never the live farm, and keep the
copy, the export, the marks and the reports in `.local-data/`, which git ignores. Nothing from a
real farm goes into the repository.

### 1. Restore a dump into a throwaway database

A backup from `pg_dump --format=custom` restores into a PostgreSQL 18 container:

```bash
docker run -d --name pb-replay-db -e POSTGRES_PASSWORD=replay -e POSTGRES_DB=replay -p 127.0.0.1:54340:5432 postgres:18
```

```bash
docker exec -i pb-replay-db pg_restore -U postgres -d replay --no-owner < .local-data/replay/farm.dump
```

Do not migrate it. The replay reads a database at any migration since the print history began:
tables that are not there yet read as empty, and newer columns (a plate's hassle level, the
printer's own print time) are used only when present.

### 2. Export it (optional)

```bash
node tools/scheduler-sim/replay.ts export postgres://postgres:replay@127.0.0.1:54340/replay .local-data/replay/export
```

The export is one JSON file per table and a `manifest.json`. It replays without a database, so a
farm's history can be kept or passed on as a folder. Export only to a folder inside `.local-data/`.

### 3. Compare

```bash
node tools/scheduler-sim/replay.ts compare postgres://postgres:replay@127.0.0.1:54340/replay .local-data/replay/2026-11-14
```

The source may also be an export folder. A marks file (below) goes last. The output folder gets:

- `report.md`: the match, the verdicts with their reasons, the delays and one row per start;
- `replay.json`: every start with the engine's choices and explanations, for your own analysis.

## How a start is judged

Each start is decided at two moments: when its printer became free (the plate before it was
cleared), and just before the start. At both, the farm is rebuilt as it was: plates and versions
made by then, orders and their stock, printers busy or waiting, presence as it was known. The
person's printer counts as ready, with the spool the person started on. The verdict comes from the
second moment, where the farm is as the person saw it.

| Verdict | Meaning |
|---|---|
| `agree` | The engine starts the same plate on that printer. |
| `same_parts` | It starts another plate with the same parts. |
| `other_plate` | It starts another plate. The reason says why the person's plate lost: `priority` (a higher-priority order), `idle_swap` (it would stand idle longer), `idle` or `tie_break` (same priority, more idle time or a plain tie-break; under 15 minutes of difference is a tie-break), `hassle_busy` (a hassle plate while nobody on site is free), `runout_unattended`, `kept_reservation`. |
| `engine_waits` | It starts nothing on that printer; the reason is its wait reason, such as `no_filament`. |
| `not_offered` | The person's plate is none of the engine's options for that printer: `no_orders`, `demand_met`, `part_in_no_order`, `plate_unprintable`, `profile_mismatch`, `not_candidate:<wait reason>`, `taken_by_other_printers`. |
| `no_plate` | The start printed a file the catalog does not know. It is not compared. |

The match is the share of `agree` among the starts with a known plate. The report also gives, for
each start, the printer the engine gives the person's plate to instead, if any, and how much later
the person started than the engine would have heated the bed at the first moment.

## What the history does not keep

The farm at a past moment is rebuilt from what the database recorded, so some of it is an
approximation (`history/farm-at.ts` names each one where it is made):

- printer modes, needs-check latches, queues, order priorities and quantities, filament links and
  colour maps are today's, not those of the moment;
- a busy printer ends when its print really ended, as if every forecast were right; a paused one
  ends its print time left after the moment, as the printer reports it;
- a spool's weight is known only for a spool that later ran out mid-print; any other counts as
  enough;
- a person's schedule counts from its last change, and everyone with a schedule may operate
  printers;
- bed measurements and print blocks are left out.

## Marks

Some inputs of the engine did not exist when the history was made, such as hassle levels or stock
targets. A marks file sets them by hand for one replay:

```json
{
  "hassle": [
    { "match": "Feather clips", "level": "hassle" },
    { "match": "Wand handles", "level": "calm" }
  ],
  "free": [{ "from": "2026-11-10T10:00", "to": "2026-11-10T15:00" }],
  "standingTargetKits": 200,
  "standingTargets": [{ "match": "Laser mice", "kits": 40 }],
  "runoutIdleMaxMin": 120,
  "historyTimes": true,
  "extraHours": [{ "day": 1, "from": "20:00", "to": "21:30" }],
  "visitCostMin": 60
}
```

| Field | What it sets |
|---|---|
| `hassle` | Hassle levels by a regular expression on the plate's name, first match first. It wins over the plate's own level. |
| `free` | Stretches, in the location's local time, in which everyone present counts as free for hassle plates. Free time people said they had is read from the history anyway. |
| `standingTargetKits` | Every order becomes a standing need with this stock target in kits. |
| `standingTargets` | Targets for orders whose name matches; they win over `standingTargetKits`. |
| `runoutIdleMaxMin` | The longest pause for a spool change before the spool is changed first (scheduler spec 17.6), for every printer instead of the farm's value. |
| `historyTimes` | `false` plans with the slicer's times only. By default the engine plans with print times from history, as on the farm. |
| `extraHours` | Weekly stretches added to every location's staffed hours. |
| `visitCostMin` | What a visit is worth in minutes of idle time (scheduler spec 18.2), for everyone instead of the farm's value. `0` replays with free visits and without the farm plan step. |

Keep marks files next to the data, in `.local-data/`.
