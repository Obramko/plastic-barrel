import { describe, expect, it } from 'vitest';
import type { Queue } from '../queues.ts';
import {
  at,
  BASE,
  datedRow,
  input,
  KITTEN,
  MIN,
  PLATES,
  plate,
  printer,
  queue,
  row,
} from './fixtures.ts';
import type {
  DecideInput,
  DecideLocation,
  DecidePrinter,
  Decision,
  NothingDecision,
  PlannedVisitTime,
} from './model.ts';
import { decide } from './player.ts';
import { waitsTogether } from './together.ts';

const S = 1000;

/** `at('10:00')` and some seconds. */
function plus(time: string, seconds: number): Date {
  return new Date(at(time).getTime() + seconds * S);
}

/** A visit the plan holds for Luna's plate, taking ready times from `opens` to `latest`. */
function lunaVisit(opens: Date, latest: Date): PlannedVisitTime {
  return { at: opens, opensAt: opens, latestAt: latest, printerIds: ['luna'] };
}

/** Three identical printers: same profile, spool and queues, so the same kind. */
function cat(name: string, clearedAt: Date): DecidePrinter {
  return printer(name, { kind: 'tabby-white', clearedAt });
}

/** Murka and Barsik with a finished plate on them, which nobody has cleared yet. */
const MURKA = printer('Murka', { kind: 'tabby-white' });
const BARSIK = printer('Barsik', { kind: 'tabby-white' });

const POST = plate('Scratching post (Kitten)', 4, { [BASE]: 1 }, { profileId: KITTEN });

/** Wand handles in two variants, the longer one first in the row, and a post for Tom. */
function day() {
  return queue('Day', [
    row('Day', ['Wand handles x10', 'Wand handles x6'], 60),
    row('Day', [POST.id], 5),
  ]);
}

/** Two rows of one group with different plates: whatever is planned, a tabby printer has a choice. */
function choice() {
  return queue('Day', [row('Day', ['Wand handles x10'], 60), row('Day', ['Wand handles x6'], 60)]);
}

/**
 * One run of the loop: the printers that wait for their visit say so, the rest are decided. What
 * the runtime does with the farm's snapshot.
 */
function run(snapshot: DecideInput): Decision[] {
  const waiting = waitsTogether(snapshot);
  const ids = new Set(waiting.map((decision) => decision.printerId));
  const rest = decide({
    ...snapshot,
    printers: snapshot.printers.filter((one) => !ids.has(one.id)),
  });
  return [...waiting, ...rest];
}

function snapshot(
  now: Date,
  printers: DecidePrinter[],
  { clearing, ...location }: Partial<DecideLocation> & { clearing?: DecidePrinter[] },
  queues: Queue[] = [day()],
): DecideInput {
  return input(now, printers, queues, {
    plates: [...PLATES, POST],
    location: { togetherS: 10 * MIN, ...location },
    clearing: clearing ?? [],
  });
}

function plateOf(decisions: Decision[], printerId: string): string | null {
  const found = decisions.find((decision) => decision.printerId === printerId);
  return found?.kind === 'start' ? found.plateId : null;
}

function waitOf(decisions: Decision[], printerId: string): NothingDecision {
  const found = decisions.find((decision) => decision.printerId === printerId);
  if (found?.kind !== 'nothing' || found.why !== 'together') {
    throw new Error(`${printerId} does not wait for its visit`);
  }
  return found;
}

/**
 * The morning of 4 December as cats: Whiskers, Murka and Barsik are identical and cleared at 0 s,
 * 59 s and 76 s. Luna's plate is planned to be cleared at 12:30. Tom, of another model, is ready at
 * 40 s after a print block and starts a four-hour post, so a visit at 14:00 is planned from then on.
 */
function morning(togetherS: number) {
  const whiskersAt = at('10:00');
  const murkaAt = plus('10:00', 59);
  const barsikAt = plus('10:00', 76);
  const luna = lunaVisit(at('12:30'), at('12:35'));
  const clearing = (cleared: string[]) =>
    [printer('Whiskers', { kind: 'tabby-white' }), MURKA, BARSIK].filter(
      (one) => !cleared.includes(one.id),
    );
  const decided: Decision[] = [];
  const keep = (decisions: Decision[]) => {
    for (const decision of decisions) {
      if (decision.kind === 'start') decided.push(decision);
    }
  };
  // 0 s: Whiskers is cleared, Murka and Barsik still hold plates.
  keep(
    run(
      snapshot(whiskersAt, [cat('Whiskers', whiskersAt)], {
        togetherS,
        visits: [luna],
        clearing: clearing(['whiskers']),
      }),
    ),
  );
  const ready = (now: Date) =>
    [cat('Whiskers', whiskersAt), cat('Murka', murkaAt), cat('Barsik', barsikAt)].filter(
      (one) => (one.clearedAt as Date).getTime() <= now.getTime() && !started(one.id),
    );
  const started = (id: string) => decided.some((decision) => decision.printerId === id);
  // 40 s: Tom's block ends; he was cleared long ago, so he never waits.
  const tomAt = plus('10:00', 40);
  const tom = printer('Tom', { profileId: KITTEN, clearedAt: at('07:00') });
  const tomRun = run(
    snapshot(tomAt, [...ready(tomAt), tom], {
      togetherS,
      visits: [luna],
      clearing: clearing(['whiskers']),
    }),
  );
  keep(tomRun);
  const tomStart = tomRun.find((decision) => decision.printerId === 'tom');
  if (tomStart?.kind !== 'start') throw new Error('Tom starts nothing');
  const tomVisit: PlannedVisitTime = {
    at: tomStart.readyAt,
    opensAt: tomStart.readyAt,
    latestAt: new Date(tomStart.readyAt.getTime() + 5 * MIN * S),
    printerIds: ['tom'],
  };
  // 59 s and 76 s: Murka, then Barsik.
  keep(
    run(
      snapshot(murkaAt, ready(murkaAt), {
        togetherS,
        visits: [luna, tomVisit],
        clearing: clearing(['whiskers', 'murka']),
      }),
    ),
  );
  keep(
    run(
      snapshot(barsikAt, ready(barsikAt), {
        togetherS,
        visits: [luna, tomVisit],
        clearing: clearing(['whiskers', 'murka', 'barsik']),
      }),
    ),
  );
  return decided;
}

describe('a printer whose file prints its plate again', () => {
  it('waits for nobody: the pass that ends is decided for now', () => {
    const now = at('10:00');
    const whiskers = cat('Whiskers', now);
    const waits = (one: DecidePrinter) =>
      waitsTogether(snapshot(now, [one], { clearing: [MURKA] }, [choice()]));
    expect(waits(whiskers)).toHaveLength(1);
    expect(waits({ ...whiskers, loop: { versionId: 'v1', freeAt: now } })).toEqual([]);
  });
});

describe('printers cleared in one visit choose together (rethink spec 7.3a)', () => {
  it('reproduces 4 December without the wait: identical printers take different variants', () => {
    const decided = morning(0);
    const plates = ['whiskers', 'murka', 'barsik'].map((id) => plateOf(decided, id));
    expect(new Set(plates).size).toBe(2);
  });

  it('puts three identical printers cleared at 0 s, 59 s and 76 s on the same variant', () => {
    const decided = morning(10 * MIN);
    const plates = ['whiskers', 'murka', 'barsik'].map((id) => plateOf(decided, id));
    expect(plates.every((one) => one !== null)).toBe(true);
    expect(new Set(plates).size).toBe(1);
    // Tom, of another model and not in the visit, did not wait.
    expect(plateOf(decided, 'tom')).toBe(POST.id);
  });

  it('puts two printers cleared 28 s apart on the same variant around a visit edge', () => {
    // Luna's visit takes plates ready until 12:30:20: Whiskers alone would land in it, Murka not.
    const luna = lunaVisit(at('12:30'), plus('12:30', 20));
    const whiskersAt = at('10:00');
    const murkaAt = plus('10:00', 28);
    const first = run(
      snapshot(whiskersAt, [cat('Whiskers', whiskersAt)], {
        visits: [luna],
        clearing: [MURKA],
      }),
    );
    expect(waitOf(first, 'whiskers').together?.withPrinterIds).toEqual(['murka']);
    const second = run(
      snapshot(murkaAt, [cat('Whiskers', whiskersAt), cat('Murka', murkaAt)], {
        visits: [luna],
        clearing: [],
      }),
    );
    expect(plateOf(second, 'whiskers')).not.toBeNull();
    expect(plateOf(second, 'whiskers')).toBe(plateOf(second, 'murka'));
  });

  it('lets a printer alone in its visit choose at once', () => {
    const now = at('10:00');
    const alone = run(snapshot(now, [cat('Whiskers', now)], { clearing: [] }, [choice()]));
    expect(plateOf(alone, 'whiskers')).not.toBeNull();
    // Its own plate does not count as one still to clear.
    const self = run(
      snapshot(now, [cat('Whiskers', now)], { clearing: [cat('Whiskers', now)] }, [choice()]),
    );
    expect(plateOf(self, 'whiskers')).not.toBeNull();
  });

  it('waits at most the set time after the clear', () => {
    const clearedAt = at('10:00');
    const before = run(
      snapshot(plus('10:09', 59), [cat('Whiskers', clearedAt)], { clearing: [MURKA] }, [choice()]),
    );
    expect(waitOf(before, 'whiskers').together?.until).toEqual(at('10:10'));
    const after = run(
      snapshot(at('10:10'), [cat('Whiskers', clearedAt)], { clearing: [MURKA] }, [choice()]),
    );
    expect(plateOf(after, 'whiskers')).not.toBeNull();
  });

  it('does not wait with the setting at 0 or left out', () => {
    const now = at('10:00');
    const off = run(
      snapshot(now, [cat('Whiskers', now)], { togetherS: 0, clearing: [MURKA] }, [choice()]),
    );
    expect(plateOf(off, 'whiskers')).not.toBeNull();
    const unknown = input(now, [cat('Whiskers', now)], [choice()], {
      plates: [...PLATES, POST],
      clearing: [MURKA],
    });
    expect(waitsTogether(unknown)).toEqual([]);
  });

  it('does not wait for a printer whose clear is unknown', () => {
    const now = at('10:00');
    const unknown = printer('Whiskers');
    const farm = snapshot(now, [unknown], { clearing: [MURKA] }, [choice()]);
    expect(waitsTogether(farm)).toEqual([]);
  });

  it('does not make a printer with nothing to print wait', () => {
    const now = at('10:00');
    const kitten = printer('Whiskers', { profileId: 'sphynx-120', clearedAt: now });
    const decisions = run(snapshot(now, [kitten], { clearing: [MURKA] }));
    const found = decisions.find((decision) => decision.printerId === 'whiskers');
    expect(found?.kind).toBe('nothing');
    expect(found?.kind === 'nothing' && found.why).not.toBe('together');
  });

  it('says whom it waits for and until when, and the lowest bed temperature it could need', () => {
    const now = at('10:00');
    const warm = PLATES.map((one) =>
      one.id === 'Wand handles x10'
        ? { ...one, bedTempC: 65 }
        : one.id === 'Wand handles x6'
          ? { ...one, bedTempC: 60 }
          : one,
    );
    const farm = input(now, [cat('Whiskers', now)], [choice()], {
      plates: [...warm, POST],
      location: { togetherS: 10 * MIN },
      clearing: [BARSIK, MURKA],
    });
    const waiting = waitsTogether(farm);
    expect(waiting).toHaveLength(1);
    const [whiskers] = waiting;
    expect(whiskers?.together).toEqual({
      until: at('10:10'),
      withPrinterIds: ['barsik', 'murka'],
      bedTempC: 60,
    });
    expect(whiskers?.sentence).toBe(
      'Whiskers chooses its plate together with Barsik and Murka, by 10:10.',
    );
  });
});

/** What the decision run gives each printer of a snapshot: its plate, or `together` for a wait. */
function outcome(farm: DecideInput): Record<string, string | null> {
  return Object.fromEntries(
    run(farm).map((one) => [
      one.printerId,
      one.kind === 'start' ? one.plateId : one.why === 'together' ? 'together' : null,
    ]),
  );
}

describe('a printer with one plate to choose from does not wait (rethink spec 7.3a)', () => {
  const now = at('10:00');

  it('23 December: with one variant in the queues, each printer starts as it is cleared', () => {
    // Five printers were cleared one after another; each could take the one plate there was, and
    // all waited seven minutes for the last one.
    const queues = [queue('Day', [row('Day', ['Wand handles x10'], 600)])];
    const farm = snapshot(now, [cat('Whiskers', now)], { clearing: [MURKA, BARSIK] }, queues);
    expect(outcome(farm)).toEqual({ whiskers: 'Wand handles x10' });
  });

  it('one plate in several rows is still one plate', () => {
    const queues = [
      queue('Day', [
        row('Day', ['Wand handles x10'], 60),
        row('Day', ['Wand handles x10'], 60),
        // Another model's plate is no choice of this printer.
        row('Day', [POST.id], 5),
      ]),
    ];
    const farm = snapshot(now, [cat('Whiskers', now)], { clearing: [MURKA] }, queues);
    expect(outcome(farm)).toEqual({ whiskers: 'Wand handles x10' });
  });

  it('plates of later groups and queues are no alternatives while the first has one', () => {
    const queues = [
      queue('Day', [
        row('Day', ['Wand handles x10'], 60),
        row('Day', ['Feather clips x24'], 48, { group: 2 }),
      ]),
      queue('The rest', [row('The rest', ['Laser mouse x4'], 40)]),
    ];
    const farm = snapshot(now, [cat('Whiskers', now)], { clearing: [MURKA] }, queues);
    expect(outcome(farm)).toEqual({ whiskers: 'Wand handles x10' });
  });

  it('the last plate of a row goes to the printer cleared first', () => {
    const queues = [
      queue('Day', [
        row('Day', ['Wand handles x10'], 10),
        row('Day', ['Feather clips x24'], 480, { group: 2 }),
      ]),
    ];
    const farm = snapshot(now, [cat('Whiskers', now)], { clearing: [MURKA] }, queues);
    expect(outcome(farm)).toEqual({ whiskers: 'Wand handles x10' });
  });

  it('a variant that another of its row leaves no chance is no alternative (7.3d)', () => {
    // Nothing is planned, so the longest mice cleared today stand for the row.
    const queues = [queue('Day', [row('Day', ['Laser mouse x2', 'Laser mouse x4'], 40)])];
    const farm = snapshot(now, [cat('Whiskers', now)], { clearing: [MURKA] }, queues);
    expect(outcome(farm)).toEqual({ whiskers: 'Laser mouse x4' });
    // Both land in one visit: the longest of them stands again.
    const both = snapshot(
      now,
      [cat('Whiskers', now)],
      { clearing: [MURKA], visits: [lunaVisit(at('14:00'), at('17:30'))] },
      queues,
    );
    expect(outcome(both)).toEqual({ whiskers: 'Laser mouse x4' });
  });

  it('the twin cleared later takes the same plate, whatever visit came in between', () => {
    const queues = [queue('Day', [row('Day', ['Laser mouse x2', 'Laser mouse x4'], 40)])];
    const later = plus('10:00', 90);
    // Whiskers started four mice at 10:00, and Tom planned a visit where two mice would land.
    const visit = (time: string, id: string): PlannedVisitTime => ({
      at: at(time),
      opensAt: at(time),
      latestAt: new Date(at(time).getTime() + 30 * MIN * S),
      printerIds: [id],
    });
    const visits = [visit('14:00', 'tom'), visit('17:00', 'whiskers')];
    const farm = snapshot(later, [cat('Murka', later)], { visits }, queues);
    expect(outcome(farm)).toEqual({ murka: 'Laser mouse x4' });
  });

  it('a shorter variant that lands in a planned visit is an alternative: the printer waits', () => {
    const queues = [queue('Day', [row('Day', ['Laser mouse x2', 'Laser mouse x4'], 40)])];
    const visits = [lunaVisit(at('14:00'), at('14:30'))];
    const farm = snapshot(now, [cat('Whiskers', now)], { clearing: [MURKA], visits }, queues);
    expect(outcome(farm)).toEqual({ whiskers: 'together' });
  });

  it('waits when the variant that wins now would miss its visit by the end of the wait', () => {
    // Both land in Luna's visit now, four mice only until 17:05: Murka, cleared at 10:06, would take
    // two while Whiskers prints four.
    const queues = [queue('Day', [row('Day', ['Laser mouse x2', 'Laser mouse x4'], 40)])];
    const visits = [lunaVisit(at('14:00'), at('17:05'))];
    const farm = snapshot(now, [cat('Whiskers', now)], { clearing: [MURKA], visits }, queues);
    expect(outcome(farm)).toEqual({ whiskers: 'together' });
  });

  it('two rows with different plates are alternatives: the printer waits', () => {
    const queues = [
      queue('Day', [row('Day', ['Wand handles x10'], 60), row('Day', ['Feather clips x24'], 48)]),
    ];
    const farm = snapshot(now, [cat('Whiskers', now)], { clearing: [MURKA] }, queues);
    expect(outcome(farm)).toEqual({ whiskers: 'together' });
  });

  it('an outside scheduler may take any plate of its queue, so any two are alternatives', () => {
    const rows = [
      row('Day', ['Wand handles x10'], 60),
      row('Day', ['Feather clips x24'], 48, { group: 2 }),
    ];
    const outside = [queue('Day', rows, { schedulerId: 'longest-first' })];
    const two = snapshot(now, [cat('Whiskers', now)], { clearing: [MURKA] }, outside);
    expect(waitsTogether(two)).toHaveLength(1);
    const single = [queue('Day', rows.slice(0, 1), { schedulerId: 'longest-first' })];
    const one = snapshot(now, [cat('Whiskers', now)], { clearing: [MURKA] }, single);
    expect(waitsTogether(one)).toEqual([]);
  });
});

describe('whom a cleared printer waits for (rethink spec 7.3a)', () => {
  const now = at('10:00');
  const waitsFor = (clearing: DecidePrinter[]) =>
    waitsTogether(snapshot(now, [cat('Whiskers', now)], { clearing }, [choice()])).flatMap(
      (one) => one.together?.withPrinterIds ?? [],
    );

  it('not for a printer with no plate of its own to take', () => {
    const sphynx = printer('Sphynx', { profileId: 'sphynx-120' });
    expect(waitsFor([sphynx])).toEqual([]);
    expect(waitsFor([sphynx, MURKA])).toEqual(['murka']);
  });

  it('not for a printer under a print block, unless its pre-heat lead has begun', () => {
    const block = { endsAt: at('12:00'), preheatS: 0, autoStart: true, measurementsAllowed: true };
    expect(waitsFor([{ ...MURKA, block }])).toEqual([]);
    expect(waitsFor([{ ...MURKA, block: { ...block, preheatS: 3 * 3600 } }])).toEqual(['murka']);
  });

  it('not for a printer at another location', () => {
    expect(waitsFor([{ ...MURKA, locationId: 'attic' }])).toEqual([]);
  });
});

describe('an order with dates in the wait for a visit (order dates spec)', () => {
  const dates = [
    { deadline: at('21:59', 4), needed: 100 },
    { deadline: null, needed: 1000 },
  ];
  const rows = (made: number) => [
    datedRow('Day', ['Wand handles x10'], 'wands', { made: 200, dates }),
    datedRow('Day', ['Feather clips x24'], 'wands', { made, dates }),
  ];
  const waits = (made: number, groupPick?: DecideInput['groupPick']) => {
    const farm = snapshot(at('10:01'), [cat('Whiskers', at('10:00'))], { clearing: [MURKA] }, [
      queue('Day', rows(made)),
    ]);
    return waitsTogether({
      ...farm,
      orders: new Map([['wands', 'active']]),
      ...(groupPick === undefined ? {} : { groupPick }),
    });
  };

  it('a printer left with one plate for the nearest date has nothing to wait for', () => {
    expect(waits(0)).toEqual([]);
  });

  it('it waits when the date is covered, and in a queue that puts idle time first', () => {
    expect(waits(100)).toHaveLength(1);
    expect(waits(0, new Map([['Day', 'least_idle']]))).toHaveLength(1);
  });
});
