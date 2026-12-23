/**
 * A small cat farm for the player's tests: printers named after cats, cat toy plates, a location with
 * presence from 08:00 to 18:00 UTC on 24 November 2026, and queues as a location gets them.
 */
import type { OrderState } from '../production/model.ts';
import { fromLegacy, type LegacyConditions } from '../queue-conditions.ts';
import type { Queue, QueueRow } from '../queues.ts';
import type { DecideInput, DecideLocation, DecidePlate, DecidePrinter } from './model.ts';

export const TABBY = 'tabby-250';
export const KITTEN = 'kitten-180';
export const HANDLE = 'wand-handle';
export const CLIP = 'feather-clip';
export const BASE = 'post-base';
export const MOUSE = 'laser-mouse';
export const LOCATION = 'cat-room';
export const H = 3600;
export const MIN = 60;

/** A moment on 24 November 2026, UTC: `at('10:00')`; `at('08:00', 1)` is the next day. */
export function at(time: string, dayOffset = 0): Date {
  const day = 24 + dayOffset;
  return new Date(`2026-11-${String(day).padStart(2, '0')}T${time}:00Z`);
}

export function plate(
  id: string,
  hours: number,
  yields: Record<string, number>,
  change: Partial<DecidePlate> = {},
): DecidePlate {
  return {
    id,
    name: id,
    profileId: TABBY,
    requiredTags: [],
    versionId: `${id}-v1`,
    printS: Math.round(hours * H),
    yields,
    confirm: [],
    ...change,
  };
}

/** The cat toy plates; names say what they make. */
export const PLATES: DecidePlate[] = [
  plate('Wand handles x10', 4, { [HANDLE]: 10 }),
  plate('Wand handles x6', 2.5, { [HANDLE]: 6 }),
  plate('Wand handles x8 (Kitten)', 3.5, { [HANDLE]: 8 }, { profileId: KITTEN }),
  plate('Feather clips x24', 1.75, { [CLIP]: 24 }),
  plate('Post base', 14, { [BASE]: 1 }),
  plate('Laser mouse x4', 7, { [MOUSE]: 4 }),
  plate('Laser mouse x2', 4, { [MOUSE]: 2 }),
];

let rowSeq = 0;

/** A row that still needs `left` of the first part its first plate makes. */
export function row(
  queueId: string,
  plateIds: string[],
  left: number,
  change: Partial<QueueRow> = {},
): QueueRow {
  rowSeq += 1;
  const first = PLATES.find((candidate) => candidate.id === plateIds[0]);
  const partId = Object.keys(first?.yields ?? { [HANDLE]: 1 })[0] ?? HANDLE;
  return {
    id: `row-${rowSeq}`,
    queueId,
    orderId: null,
    group: 1,
    position: rowSeq,
    plateIds,
    targets: { [partId]: left },
    rules: {},
    progress: { [partId]: { target: left, made: 0, printing: 0, left } },
    done: false,
    ...change,
  };
}

/**
 * A row from order `orderId` whose order still needs `orderLeft` of the first part its first plate
 * makes, capped at `cap` or uncapped (shared order counter spec 5.4).
 */
export function orderRow(
  queueId: string,
  plateIds: string[],
  orderId: string,
  orderLeft: number,
  cap: number | null = null,
  change: Partial<QueueRow> = {},
): QueueRow {
  const base = row(queueId, plateIds, orderLeft, { orderId, ...change });
  const partId = Object.keys(base.targets)[0] ?? HANDLE;
  const order = { needed: orderLeft, made: 0, printing: 0, left: orderLeft };
  const left = cap === null ? orderLeft : Math.min(orderLeft, cap);
  return {
    ...base,
    targets: { [partId]: cap },
    progress: { [partId]: { target: cap, made: 0, printing: 0, left, order } },
    ...change,
  };
}

/** How much of a part an order has: made, printing, and what each of its dates needs. */
export interface DatedCount {
  made: number;
  printing?: number;
  dates: Array<{ deadline: Date | null; needed: number }>;
}

/**
 * An uncapped row from order `orderId` with several dates, for the first part its first plate makes
 * (order dates spec); the last date needs the whole order.
 */
export function datedRow(
  queueId: string,
  plateIds: string[],
  orderId: string,
  { made, printing = 0, dates }: DatedCount,
  change: Partial<QueueRow> = {},
): QueueRow {
  const needed = dates.at(-1)?.needed ?? 0;
  const left = Math.max(0, needed - made - printing);
  const base = orderRow(queueId, plateIds, orderId, left);
  const partId = Object.keys(base.targets)[0] ?? HANDLE;
  const order = { needed, made, printing, left, dates };
  return {
    ...base,
    progress: { [partId]: { target: null, made: 0, printing: 0, left, order } },
    ...change,
  };
}

export function queue(
  id: string,
  rows: QueueRow[],
  change: Partial<Queue> & Partial<LegacyConditions> = {},
): Queue {
  const { ends = 'any', spoolLasts = false, days, from, to, shift, ...rest } = change;
  return {
    id,
    owner: { kind: 'location', id: LOCATION },
    preset: null,
    name: id,
    position: 1,
    conditions: fromLegacy({ ends, spoolLasts, days, from, to, shift }),
    teams: [],
    colour: 'series-2',
    schedulerId: 'player',
    rows: rows.map((r) => ({ ...r, queueId: id })),
    ...rest,
  };
}

export function printer(name: string, change: Partial<DecidePrinter> = {}): DecidePrinter {
  return {
    id: name.toLowerCase(),
    name,
    locationId: LOCATION,
    profileId: TABBY,
    tags: [],
    coolingS: 0,
    startS: 0,
    queueIds: ['Manual', 'Day', 'Night', 'The rest'],
    takes: () => true,
    runouts: () => [],
    fits: () => true,
    block: null,
    measurement: null,
    spool: { material: 'PLA', colour: 'white' },
    kind: name,
    ...change,
  };
}

export function location(change: Partial<DecideLocation> = {}): DecideLocation {
  return {
    id: LOCATION,
    zone: 'UTC',
    presence: [
      { from: at('08:00'), to: at('18:00') },
      { from: at('08:00', 1), to: at('18:00', 1) },
    ],
    presenceEnd: at('18:00'),
    visits: [],
    toleranceS: 30 * MIN,
    ...change,
  };
}

export function input(
  now: Date,
  printers: DecidePrinter[],
  queues: Queue[],
  change: {
    location?: Partial<DecideLocation>;
    orders?: Record<string, OrderState>;
    plates?: DecidePlate[];
    /** The printers whose plate waits for a person and that choose one once it is cleared. */
    clearing?: DecidePrinter[];
  } = {},
): DecideInput {
  return {
    now,
    printers,
    queues: new Map(queues.map((q) => [q.id, q])),
    plates: new Map((change.plates ?? PLATES).map((p) => [p.id, p])),
    orders: new Map(Object.entries(change.orders ?? {})),
    locations: new Map([[LOCATION, location(change.location)]]),
    clearing: change.clearing ?? [],
    printerNames: new Map(
      [
        'Whiskers',
        'Mittens',
        'Tom',
        'Luna',
        ...[...printers, ...(change.clearing ?? [])].map((p) => p.name),
      ].map((name) => [name.toLowerCase(), name]),
    ),
  };
}
