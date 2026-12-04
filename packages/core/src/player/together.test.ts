import { describe, expect, it } from 'vitest';
import { at, BASE, input, KITTEN, MIN, PLATES, plate, printer, queue, row } from './fixtures.ts';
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

const POST = plate('Scratching post (Kitten)', 4, { [BASE]: 1 }, { profileId: KITTEN });

/** Wand handles in two variants, the longer one first in the row, and a post for Tom. */
function day() {
  return queue('Day', [
    row('Day', ['Wand handles x10', 'Wand handles x6'], 60),
    row('Day', [POST.id], 5),
  ]);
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
  location: Partial<DecideLocation>,
): DecideInput {
  return input(now, printers, [day()], {
    plates: [...PLATES, POST],
    location: { togetherS: 10 * MIN, ...location },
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
    ['whiskers', 'murka', 'barsik'].filter((id) => !cleared.includes(id));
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
        clearing: ['murka'],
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
    const alone = run(snapshot(now, [cat('Whiskers', now)], { clearing: [] }));
    expect(plateOf(alone, 'whiskers')).not.toBeNull();
    // Its own plate does not count as one still to clear.
    const self = run(snapshot(now, [cat('Whiskers', now)], { clearing: ['whiskers'] }));
    expect(plateOf(self, 'whiskers')).not.toBeNull();
  });

  it('waits at most the set time after the clear', () => {
    const clearedAt = at('10:00');
    const before = run(
      snapshot(plus('10:09', 59), [cat('Whiskers', clearedAt)], { clearing: ['murka'] }),
    );
    expect(waitOf(before, 'whiskers').together?.until).toEqual(at('10:10'));
    const after = run(snapshot(at('10:10'), [cat('Whiskers', clearedAt)], { clearing: ['murka'] }));
    expect(plateOf(after, 'whiskers')).not.toBeNull();
  });

  it('does not wait with the setting at 0 or left out', () => {
    const now = at('10:00');
    const off = run(snapshot(now, [cat('Whiskers', now)], { togetherS: 0, clearing: ['murka'] }));
    expect(plateOf(off, 'whiskers')).not.toBeNull();
    const unknown = input(now, [cat('Whiskers', now)], [day()], {
      plates: [...PLATES, POST],
      location: { clearing: ['murka'] },
    });
    expect(waitsTogether(unknown)).toEqual([]);
  });

  it('does not wait for a printer whose clear is unknown', () => {
    const now = at('10:00');
    const unknown = printer('Whiskers');
    expect(waitsTogether(snapshot(now, [unknown], { clearing: ['murka'] }))).toEqual([]);
  });

  it('does not make a printer with nothing to print wait', () => {
    const now = at('10:00');
    const kitten = printer('Whiskers', { profileId: 'sphynx-120', clearedAt: now });
    const decisions = run(snapshot(now, [kitten], { clearing: ['murka'] }));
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
    const farm = input(now, [cat('Whiskers', now)], [day()], {
      plates: [...warm, POST],
      location: { togetherS: 10 * MIN, clearing: ['barsik', 'murka'] },
    });
    const waiting = waitsTogether({
      ...farm,
      printerNames: new Map([
        ['whiskers', 'Whiskers'],
        ['murka', 'Murka'],
        ['barsik', 'Barsik'],
      ]),
    });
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
