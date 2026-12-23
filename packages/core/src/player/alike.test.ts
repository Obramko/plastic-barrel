import { describe, expect, it } from 'vitest';
import {
  at,
  datedRow,
  input,
  KITTEN,
  MIN,
  PLATES,
  printer,
  queue,
  row,
  TABBY,
} from './fixtures.ts';
import type { DecideInput, DecidePrinter, PlannedVisitTime } from './model.ts';
import { decide } from './player.ts';

/** A small seeded random source, so a failing farm can be rebuilt from its seed. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

const CATS = [
  'Whiskers',
  'Mittens',
  'Tom',
  'Luna',
  'Felix',
  'Smudge',
  'Ginger',
  'Pepper',
  'Shadow',
  'Socks',
];
const QUEUES = ['Manual', 'Day', 'Night', 'The rest'];

/** A farm in which some printers are copies of others: same kind, other names. */
function farm(seed: number, dated = false): DecideInput {
  const next = random(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  const kinds = Array.from({ length: 1 + Math.floor(next() * 3) }, (_, index) => {
    const black = next() < 0.3;
    return {
      kind: `kind-${index}`,
      profileId: next() < 0.7 ? TABBY : KITTEN,
      startS: pick([0, 10 * MIN, 20 * MIN]),
      coolingS: pick([0, 5 * MIN]),
      queueIds: next() < 0.8 ? QUEUES : ['Day', 'The rest'],
      takes: (r: { rules: Record<string, unknown> }) => !black || Object.keys(r.rules).length === 0,
    };
  });
  const printers: DecidePrinter[] = CATS.slice(0, 2 + Math.floor(next() * 8)).map((name) => {
    const kind = pick(kinds);
    return printer(name, kind);
  });
  const plateIds = PLATES.map((plate) => plate.id);
  const queues = QUEUES.map((name) =>
    queue(
      name,
      Array.from({ length: Math.floor(next() * 4) }, () => {
        const change = {
          group: 1 + Math.floor(next() * 2),
          rules: next() < 0.2 ? { [plateIds[0] ?? '']: [] } : {},
        };
        const variants = [pick(plateIds), pick(plateIds)];
        const left = pick([2, 6, 10, 24, 30]);
        if (!dated) return row(name, variants, left, change);
        const dates = [
          { deadline: at('21:59', 4), needed: 40 },
          { deadline: null, needed: 60 },
        ];
        return datedRow(name, variants, 'wands', { made: 60 - left, dates }, change);
      }),
      { ends: name === 'Day' ? 'here' : name === 'Night' ? 'away' : 'any' },
    ),
  );
  const now = at(pick(['07:00', '09:30', '12:15', '16:40', '17:45', '22:00']));
  const visits: PlannedVisitTime[] =
    next() < 0.5
      ? []
      : [
          {
            at: at(pick(['11:00', '14:30', '16:45'])),
            opensAt: at('11:00'),
            latestAt: at('17:15'),
            printerIds: ['someone'],
          },
        ];
  return input(now, printers, queues, { location: { visits }, orders: { wands: 'active' } });
}

describe('printers that are alike count once (rethink spec 7.6a)', () => {
  it('the shortcut decides exactly as the plain computation on 200 farms', () => {
    let starts = 0;
    let shared = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const snapshot = farm(seed);
      const shortcut = decide(snapshot, { alike: true });
      const plain = decide(snapshot, { alike: false });
      expect(shortcut, `seed ${seed}`).toEqual(plain);
      starts += plain.filter((decision) => decision.kind === 'start').length;
      const kinds = snapshot.printers.map((p) => p.kind);
      if (new Set(kinds).size < kinds.length) shared += 1;
    }
    // The farms exercise the shortcut: many starts, and printers that share a kind.
    expect(starts).toBeGreaterThan(300);
    expect(shared).toBeGreaterThan(150);
  });

  it('it does so with an order of several dates', () => {
    let forDate = 0;
    for (let seed = 1; seed <= 200; seed += 1) {
      const snapshot = farm(seed, true);
      const plain = decide(snapshot, { alike: false });
      expect(decide(snapshot), `seed ${seed}`).toEqual(plain);
      forDate += plain.filter((one) => one.kind === 'start' && one.lackingBy !== null).length;
    }
    expect(forDate).toBeGreaterThan(20);
  });
});
