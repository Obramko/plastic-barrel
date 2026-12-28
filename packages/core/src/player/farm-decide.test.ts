import { describe, expect, it } from 'vitest';
import { farmDecide, type Pick } from './farm-decide.ts';
import { at, H, input, MIN, PLATES, printer, queue, row } from './fixtures.ts';
import { listOrder } from './list-order.ts';
import type { DecideInput, DecidePrinter, Decision, PlannedVisitTime } from './model.ts';
import { decide, player } from './player.ts';

const byPlayer: Pick = (_id, narrowed) => ({ kind: 'now', decisions: player.decide(narrowed) });

/** A small pseudo-random generator, so a failing farm can be built again from its seed. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

const NAMES = ['Whiskers', 'Mittens', 'Tom', 'Luna', 'Ginger', 'Socks'];
const QUEUES = ['Manual', 'Day', 'Night', 'The rest'];

/** A cat farm of a few ready printers and rows that run out, drawn from `seed`. */
function farm(seed: number): DecideInput {
  const next = random(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  const queues = QUEUES.map((id) => {
    const rows = Array.from({ length: Math.floor(next() * 3) }, (_, index) => {
      const plates = [pick(PLATES).id, ...(next() < 0.4 ? [pick(PLATES).id] : [])];
      return row(id, [...new Set(plates)], 1 + Math.floor(next() * 20), {
        group: 1 + Math.floor(next() * 2),
        position: index,
      });
    });
    const ends = id === 'Day' ? 'here' : id === 'Night' ? 'away' : 'any';
    return queue(id, rows, { ends });
  });
  const printers: DecidePrinter[] = NAMES.slice(0, 2 + Math.floor(next() * 4)).map((name) => {
    const queueIds = QUEUES.filter(() => next() < 0.8);
    const coolingS = Math.floor(next() * 3) * 10 * MIN;
    // Printers are alike (7.6a) only with the same queues and cooling.
    const kind = next() < 0.5 ? JSON.stringify([queueIds, coolingS]) : name;
    return printer(name, { queueIds, coolingS, kind });
  });
  const visits: PlannedVisitTime[] =
    next() < 0.5
      ? [
          {
            at: at('15:00'),
            opensAt: at('14:40'),
            latestAt: at('15:10'),
            printerIds: ['pumpkin'],
          },
        ]
      : [];
  return input(at(pick(['09:00', '13:00', '17:30', '20:00'])), printers, queues, {
    location: { visits },
  });
}

/**
 * What a decision starts and by which rule. The sentence is left out: a printer that walks on after
 * the others took its row now goes through the player's rule 1 alone, so a plate that lands in a
 * planned visit names the visit's printers ("with Mittens"), where the player alone said none.
 */
function shape(decisions: Decision[]) {
  return decisions
    .map((one) =>
      one.kind === 'start'
        ? [one.printerId, one.rowId, one.plateId, one.rule, one.endsAt.toISOString()]
        : [one.printerId, one.why, one.sentence],
    )
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
}

describe('the farm walks the queues and asks each queue’s scheduler (rethink spec 11.6b)', () => {
  it('with every queue on the player, starts what the player alone starts, on 200 cat farms', () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const farmInput = farm(seed);
      const alone = decide(farmInput);
      const walked = farmDecide(farmInput, byPlayer);
      expect({ seed, decisions: shape(walked.decisions) }).toEqual({
        seed,
        decisions: shape(alone),
      });
      expect(walked.pending).toEqual([]);
    }
  });

  const night = () =>
    queue('Night', [row('Night', ['Post base'], 1), row('Night', ['Laser mouse x4'], 8)], {
      schedulerId: 'longest-plate-first',
    });

  it('leaves a printer that reached an outside scheduler’s queue waiting for its answer', () => {
    const whiskers = printer('Whiskers', { queueIds: ['Manual', 'Night'] });
    const asked: DecideInput[] = [];
    const walked = farmDecide(
      input(at('20:00'), [whiskers], [queue('Manual', []), night()]),
      (id, narrowed) => {
        if (id === 'player') return byPlayer(id, narrowed);
        asked.push(narrowed);
        return { kind: 'later' };
      },
    );
    expect(walked.decisions).toEqual([]);
    expect(walked.pending).toEqual([
      {
        printerId: 'whiskers',
        schedulerId: 'longest-plate-first',
        queueIds: ['Night'],
        passedOver: [{ queueId: 'Manual', why: 'empty' }],
      },
    ]);
    expect(asked[0]?.printers.map((one) => [one.id, one.queueIds, one.walked])).toEqual([
      ['whiskers', ['Night'], [{ queueId: 'Manual', why: 'empty' }]],
    ]);
  });

  it('a scheduler that gives Whiskers nothing sends it on to the next queue', () => {
    const whiskers = printer('Whiskers', { queueIds: ['Night', 'The rest'] });
    const rest = queue('The rest', [row('The rest', ['Feather clips x24'], 24)]);
    const walked = farmDecide(input(at('20:00'), [whiskers], [night(), rest]), (id, narrowed) =>
      id === 'player'
        ? byPlayer(id, narrowed)
        : {
            kind: 'now',
            decisions: narrowed.printers.map((one) => ({
              kind: 'nothing',
              printerId: one.id,
              why: 'empty',
              passedOver: [],
              sentence: 'Whiskers waits for a long plate.',
            })),
          },
    );
    expect(walked.decisions).toEqual([
      expect.objectContaining({
        printerId: 'whiskers',
        kind: 'start',
        plateId: 'Feather clips x24',
        passedOver: [{ queueId: 'Night', why: 'declined' }],
      }),
    ]);
  });

  it('Whiskers and Mittens ready together at Day and Night on the player go to one call', () => {
    const whiskers = printer('Whiskers', { queueIds: ['Day'] });
    const mittens = printer('Mittens', { queueIds: ['Night'] });
    const calls: string[][] = [];
    farmDecide(
      input(
        at('10:00'),
        [whiskers, mittens],
        [
          queue('Day', [row('Day', ['Feather clips x24'], 24)]),
          queue('Night', [row('Night', ['Laser mouse x4'], 8)]),
        ],
      ),
      (id, narrowed) => {
        calls.push(narrowed.printers.map((one) => one.id));
        return byPlayer(id, narrowed);
      },
    );
    expect(calls).toEqual([['mittens', 'whiskers']]);
  });

  it('a plate given out in one round counts against its row before the next printer walks', () => {
    const whiskers = printer('Whiskers', { queueIds: ['Night', 'The rest'] });
    const mittens = printer('Mittens', { queueIds: ['The rest'] });
    // Night's scheduler takes the last clips for Whiskers from The rest's row, so Mittens finds it taken.
    const clips = row('The rest', ['Feather clips x24'], 24);
    const outside: Pick = (id, narrowed) =>
      id === 'player'
        ? byPlayer(id, narrowed)
        : {
            kind: 'now',
            decisions: narrowed.printers.map((one) => ({
              kind: 'nothing',
              printerId: one.id,
              why: 'empty',
              passedOver: [],
              sentence: 'Nothing long enough.',
            })),
          };
    const walked = farmDecide(
      input(at('10:00'), [whiskers, mittens], [night(), queue('The rest', [clips])]),
      outside,
    );
    const starting = walked.decisions.filter((one) => one.kind === 'start');
    expect(starting.map((one) => one.printerId)).toHaveLength(1);
    expect(walked.decisions.find((one) => one.kind === 'nothing')).toMatchObject({
      why: 'taken',
    });
  });
});

describe('a plate whose filament needs a person waits alone (rethink spec 6.5b)', () => {
  const NEW = 'Post base';
  /** A printer whose filament the profile of `Post base` says nothing about. */
  const unsure = (name: string, change: Partial<DecidePrinter> = {}) =>
    printer(name, {
      queueIds: ['Day', 'Night'],
      confirms: (_row, plateId) => (plateId === NEW ? ['filament_unmapped'] : []),
      ...change,
    });
  const starts = (decisions: Decision[]) =>
    decisions.map((one) =>
      one.kind === 'start'
        ? [one.printerId, one.plateId, one.awaitsConfirmation]
        : [one.printerId, one.why],
    );
  const run = (printers: DecidePrinter[], queues: ReturnType<typeof queue>[], pick = byPlayer) =>
    farmDecide(input(at('10:00'), printers, queues), pick).decisions;

  it('prints the other plate of the row, the next row and the next queue instead', () => {
    const one = unsure('Whiskers');
    const sameRow = queue('Day', [row('Day', [NEW, 'Wand handles x6'], 20)]);
    const nextGroup = queue('Day', [
      row('Day', [NEW], 1),
      row('Day', ['Feather clips x24'], 24, { group: 2 }),
    ]);
    const only = queue('Day', [row('Day', [NEW], 1)]);
    const night = queue('Night', [row('Night', ['Laser mouse x2'], 2)]);
    expect(starts(run([one], [sameRow]))).toEqual([['whiskers', 'Wand handles x6', []]]);
    expect(starts(run([one], [nextGroup]))).toEqual([['whiskers', 'Feather clips x24', []]]);
    const [decision] = run([one], [only, night]);
    expect(starts(decision === undefined ? [] : [decision])).toEqual([
      ['whiskers', 'Laser mouse x2', []],
    ]);
    expect(decision?.passedOver).toEqual([{ queueId: 'Day', why: 'filament' }]);
  });

  it('waits for the person when the printer has nothing else, and names what it passed', () => {
    const day = queue('Day', []);
    const night = queue('Night', [row('Night', [NEW], 1)]);
    const [decision] = run([unsure('Whiskers')], [day, night]);
    expect(decision).toMatchObject({
      kind: 'start',
      plateId: NEW,
      awaitsConfirmation: ['filament_unmapped'],
      passedOver: [{ queueId: 'Day', why: 'empty' }],
    });
  });

  it('takes the last plate of a row from no printer that can print it by itself', () => {
    const day = queue('Day', [row('Day', [NEW], 1)]);
    const sure = printer('Whiskers', { queueIds: ['Day'] });
    // Luna decides first by name, and still leaves the plate to Whiskers.
    expect(starts(run([unsure('Luna', { queueIds: ['Day'] }), sure], [day]))).toEqual([
      ['luna', 'taken'],
      ['whiskers', NEW, []],
    ]);
  });

  it('goes on with a plate a person confirmed, or that the file under way prints again', () => {
    const day = queue('Day', [
      row('Day', [NEW], 2),
      row('Day', ['Feather clips x24'], 24, { group: 2 }),
    ]);
    const loop = { versionId: `${NEW}-v1`, freeAt: at('10:00') };
    const plates = (change: Partial<DecidePrinter>) =>
      run([unsure('Whiskers', change)], [day]).map((one) => one.kind === 'start' && one.plateId);
    expect(plates({ confirmedPlateId: NEW })).toEqual([NEW]);
    expect(plates({ loop })).toEqual([NEW]);
    expect(plates({ loop: { ...loop, refilled: true } })).toEqual(['Feather clips x24']);
  });

  it('comes back to it after an outside scheduler gave the printer nothing', () => {
    const day = queue('Day', [row('Day', [NEW], 1)]);
    const night = queue('Night', [row('Night', ['Laser mouse x2'], 2)], { schedulerId: 'outside' });
    const pick: Pick = (id, narrowed) =>
      id === 'player' ? byPlayer(id, narrowed) : { kind: 'now', decisions: [] };
    expect(starts(run([unsure('Whiskers')], [day, night], pick))).toEqual([
      ['whiskers', NEW, ['filament_unmapped']],
    ]);
  });
});

describe('the list order (rethink spec 11.6i)', () => {
  it('takes the first fitting plate of the first group of the queue', () => {
    const whiskers = printer('Whiskers', { queueIds: ['Night'] });
    const decisions = listOrder.decide(
      input(
        at('20:00'),
        [whiskers],
        [
          queue('Night', [
            row('Night', ['Post base', 'Laser mouse x4'], 1),
            row('Night', ['Laser mouse x2'], 8, { group: 2 }),
          ]),
        ],
      ),
    );
    expect(decisions).toEqual([
      expect.objectContaining({
        kind: 'start',
        printerId: 'whiskers',
        plateId: 'Post base',
        endsAt: new Date(at('20:00').getTime() + 14 * H * 1000),
        sentence: 'Whiskers takes Post base from Night in list order.',
      }),
    ]);
  });
});
