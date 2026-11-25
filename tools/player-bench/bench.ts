/**
 * Times the simple player on generated cat farms of 10, 50 and 100 printers (scheduler rethink
 * spec 17, stages 5 and 6): `decide` with every printer ready at once and with one ready, and the
 * forecast played forward over seven days. `node tools/player-bench/bench.ts [runs]`.
 *
 * A farm has two printer profiles, four filament colours, the four queues of a new location and
 * forty rows of cat toy plates, presence from 08:00 to 18:00 every day. Printers of the same profile
 * and colour are alike (spec 7.6a).
 */
import {
  type DecideInput,
  type DecidePlate,
  type DecidePrinter,
  decide,
  playForward,
  presenceEndOf,
  type Queue,
  type QueueRow,
  visitsFor,
} from '@plastic-barrel/core';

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
      name,
      position: QUEUES.indexOf(name),
      ends: ENDS[name],
      spoolLasts: false,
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
      spoolLasts: () => true,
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

/** The forecast played over `days`, with the number of starts it gave out. */
function forecast(
  input: DecideInput,
  windows: Array<{ from: Date; to: Date }>,
  days: number,
): number {
  return playForward({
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
  }).starts.length;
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
