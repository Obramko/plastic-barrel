/**
 * Times the simple player on generated cat farms of 10, 50 and 100 printers (scheduler rethink
 * spec 17, stages 5 and 6): `decide` with every printer ready at once and with one ready, and the
 * forecast played forward over seven days. `node tools/player-bench/bench.ts [runs]`.
 *
 * A farm has two printer profiles, four filament colours, the four queues of a new location and
 * forty rows of cat toy plates, presence from 08:00 to 18:00 every day. Printers of the same profile
 * and colour are alike (spec 7.6a).
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  type DecideInput,
  type DecidePlate,
  type DecidePrinter,
  decide,
  type ForecastInput,
  forecastSteps,
  fromLegacy,
  playForward,
  presenceEndOf,
  type Queue,
  type QueueRow,
  visitsFor,
} from '@plastic-barrel/core';
import { ForecastRunner } from '../../packages/api/src/forecast-runner.ts';

const RUNS = Number(process.argv[2] ?? 20);
const START = Date.parse('2026-11-24T08:00:00Z');
const H = 3_600_000;
const PROFILES = ['tabby-250', 'kitten-180'];
const COLOURS = ['black', 'white', 'ginger', 'grey'];
const QUEUES = ['Manual', 'Day', 'Night', 'The rest'] as const;
const ENDS = { Manual: 'any', Day: 'here', Night: 'away', 'The rest': 'any' } as const;

/** A seeded random source, so every run times the same farm. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function farm(
  printerCount: number,
  scale = 1,
): {
  input: DecideInput;
  windows: Array<{ from: Date; to: Date }>;
} {
  const next = random(printerCount);
  const plates: DecidePlate[] = [];
  for (const profileId of PROFILES) {
    for (const [name, hours, count] of [
      ['Wand handles', 4, 10],
      ['Wand handles small', 2.5, 6],
      ['Feather clips', 1.75, 24],
      ['Laser mouse', 7, 4],
      ['Post base', 14, 1],
      ['Post caps', 1.5, 4],
    ] as const) {
      plates.push({
        id: `${name} ${profileId}`,
        name,
        profileId,
        requiredTags: [],
        versionId: `${name} ${profileId} v1`,
        printS: hours * 3600,
        yields: { [name]: count },
        confirm: [],
      });
    }
  }
  const queues = new Map<string, Queue>();
  let rowId = 0;
  for (const name of QUEUES) {
    const rows: QueueRow[] = [];
    const count = name === 'Manual' ? 4 : 12;
    for (let i = 0; i < count; i++) {
      const toy = plates[Math.floor(next() * 6)] as DecidePlate;
      const part = Object.keys(toy.yields)[0] as string;
      const target = (20 + Math.floor(next() * 200)) * scale;
      rowId += 1;
      rows.push({
        id: `row-${rowId}`,
        queueId: name,
        orderId: null,
        group: 1 + Math.floor(i / 3),
        position: i,
        plateIds: PROFILES.map((profileId) => `${toy.name} ${profileId}`),
        targets: { [part]: target },
        rules: {},
        progress: { [part]: { target, made: 0, printing: 0, left: target } },
        done: false,
      });
    }
    queues.set(name, {
      id: name,
      owner: { kind: 'location', id: 'cat-room' },
      preset: null,
      schedulerId: 'player',
      name,
      position: QUEUES.indexOf(name),
      conditions: fromLegacy({ ends: ENDS[name], spoolLasts: false }),
      teams: [],
      colour: 'series-2',
      rows,
    });
  }
  const printers: DecidePrinter[] = Array.from({ length: printerCount }, (_, index) => {
    const profileId = PROFILES[index % 2] as string;
    const colour = COLOURS[index % 4] as string;
    return {
      id: `cat-${index}`,
      name: `Cat ${String(index).padStart(3, '0')}`,
      locationId: 'cat-room',
      profileId,
      tags: [],
      coolingS: 300,
      startS: 900,
      queueIds: [...QUEUES],
      takes: () => true,
      runouts: () => [],
      fits: () => true,
      block: null,
      measurement: null,
      spool: { material: 'PLA', colour },
      kind: `${profileId}|${colour}`,
    };
  });
  const windows = Array.from({ length: 35 }, (_, day) => ({
    from: new Date(START + day * 24 * H),
    to: new Date(START + day * 24 * H + 10 * H),
  }));
  return {
    windows,
    input: {
      now: new Date(START + 2 * H),
      printers,
      queues,
      plates: new Map(plates.map((plate) => [plate.id, plate])),
      orders: new Map(),
      locations: new Map([
        [
          'cat-room',
          {
            id: 'cat-room',
            zone: 'UTC',
            presence: windows,
            presenceEnd: windows[0]?.to ?? null,
            visits: [],
            toleranceS: 1800,
          },
        ],
      ]),
      printerNames: new Map(printers.map((printer) => [printer.id, printer.name])),
    },
  };
}

function median(times: number[]): number {
  const sorted = [...times].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function time(runs: number, work: () => unknown): number {
  const times: number[] = [];
  for (let run = 0; run < runs; run++) {
    const from = performance.now();
    work();
    times.push(performance.now() - from);
  }
  return median(times);
}

/** The farm's visit values the forecast plans its visits with: 20 min tolerance, 30 min apart. */
const VISIT_VALUES = {
  toleranceS: 20 * 60,
  intervalS: 30 * 60,
  idleAllowance: 0,
  clearMinS: 15,
  clearMaxS: 90,
  spoolChangeMaxS: 300,
};

/** What the forecast over `days` plays. */
function forecastInput(
  input: DecideInput,
  windows: Array<{ from: Date; to: Date }>,
  days: number,
): ForecastInput {
  return {
    ...input,
    waiting: new Map(),
    until: new Date(input.now.getTime() + days * 24 * H),
    visits: (locationId, ready, now, lastVisitAt) =>
      visitsFor({
        presence: windows.map((window) => ({ locationId, userId: null, ...window })),
        farmValues: VISIT_VALUES,
        people: {},
        ready,
        lastVisitAt,
        now,
      }),
    presenceEndAt: (_id, at) =>
      presenceEndOf(
        windows,
        at,
        new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + 1)),
      ),
  };
}

/** The forecast played over `days`, with the number of starts it gave out. */
function forecast(
  input: DecideInput,
  windows: Array<{ from: Date; to: Date }>,
  days: number,
): number {
  return playForward(forecastInput(input, windows, days)).starts.length;
}

console.log(`median of ${RUNS} runs, in ms`);
console.log(
  'printers | decide, all ready | without 7.6a | decide, one ready | forecast, 7 days | starts in forecast',
);
for (const count of [10, 50, 100]) {
  const { input, windows } = farm(count);
  const all = time(RUNS, () => decide(input));
  const plain = time(RUNS, () => decide(input, { alike: false }));
  const one = time(RUNS, () => decide({ ...input, printers: input.printers.slice(0, 1) }));
  let starts = 0;
  const week = time(Math.max(1, Math.floor(RUNS / 4)), () => {
    starts = forecast(input, windows, 7);
  });
  console.log(
    `${String(count).padStart(8)} | ${all.toFixed(1).padStart(17)} | ${plain.toFixed(1).padStart(12)} | ${one.toFixed(2).padStart(17)} | ${week.toFixed(0).padStart(16)} | ${starts}`,
  );
}

// The time bars (stage 6) play a day, a week or a month on queues that hold a month of work.
console.log('\ntime bars, queues that last a month');
console.log('printers | day | starts | week | starts | month | starts');
for (const count of [10, 50, 100]) {
  const { input, windows } = farm(count, 30);
  const cells: string[] = [];
  for (const days of [1, 7, 30]) {
    let starts = 0;
    const ms = time(Math.max(1, Math.floor(RUNS / (days === 30 ? 10 : 4))), () => {
      starts = forecast(input, windows, days);
    });
    cells.push(ms.toFixed(0), String(starts));
  }
  console.log(`${String(count).padStart(8)} | ${cells.join(' | ')}`);
}

// A request while the server plays a month's forecast for 100 printers: a small HTTP server on the
// same thread, and another process that sends it a request every 10 ms and times the answers.
// Played in one go, as before, a request waits for the whole forecast; played in slices on the
// forecast runner, it waits for a slice at most.
console.log('\nrequests during a month forecast, 100 printers: how long a request waits, in ms');
console.log('forecast | forecast ms | requests | median wait | 95th | longest');
{
  const { input, windows } = farm(100, 30);
  const server = createServer((_request, response) => response.end('ok'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  for (const [name, play] of [
    ['in one go', async () => playForward(forecastInput(input, windows, 30))],
    [
      'in slices',
      async () =>
        new ForecastRunner({ keep: 0 }).run('bench', () =>
          forecastSteps(forecastInput(input, windows, 30)),
        ),
    ],
  ] as const) {
    // The client sends a request every 10 ms until stdin closes, then prints each wait.
    const client = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const waits = []; let open = true; process.stdin.on('end', () => { open = false; }); process.stdin.resume();
         console.log('ready');
         while (open) { const from = performance.now(); await (await fetch('http://127.0.0.1:${port}/')).text(); waits.push(performance.now() - from); await new Promise((r) => setTimeout(r, 10)); }
         console.log(JSON.stringify(waits));`,
      ],
      { stdio: ['pipe', 'pipe', 'inherit'] },
    );
    let out = '';
    client.stdout.on('data', (chunk) => {
      out += chunk;
    });
    while (!out.includes('ready')) await new Promise((resolve) => setTimeout(resolve, 5));
    await new Promise((resolve) => setTimeout(resolve, 100));
    const from = performance.now();
    await play();
    const forecastMs = performance.now() - from;
    await new Promise((resolve) => setTimeout(resolve, 50));
    client.stdin.end();
    await new Promise((resolve) => client.on('close', resolve));
    const waits: number[] = JSON.parse(out.split('\n').filter(Boolean).at(-1) ?? '[]');
    const sorted = [...waits].sort((a, b) => a - b);
    const at = (share: number) =>
      sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? 0;
    console.log(
      `${name.padStart(9)} | ${forecastMs.toFixed(0).padStart(11)} | ${String(waits.length).padStart(8)} | ${at(0.5).toFixed(1).padStart(11)} | ${at(0.95).toFixed(1).padStart(4)} | ${(sorted.at(-1) ?? 0).toFixed(0)}`,
    );
  }
  server.close();
}
