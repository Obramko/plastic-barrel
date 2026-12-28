import { describe, expect, it } from 'vitest';
import {
  at,
  H,
  HANDLE,
  input,
  KITTEN,
  MIN,
  orderRow,
  plate,
  printer,
  queue,
  row,
} from './fixtures.ts';
import type { Decision, PlannedVisitTime, StartDecision } from './model.ts';
import { decide } from './player.ts';

function visit(time: string): PlannedVisitTime {
  const opens = at(time);
  return {
    at: opens,
    opensAt: opens,
    latestAt: new Date(opens.getTime() + 30 * MIN * 1000),
    printerIds: ['whiskers'],
  };
}

function starts(decisions: Decision[]): Record<string, string> {
  return Object.fromEntries(
    decisions.flatMap((d) => (d.kind === 'start' ? [[d.printerId, d.plateId]] : [])),
  );
}

function startOf(decisions: Decision[], printerId: string): StartDecision {
  const found = decisions.find((d) => d.printerId === printerId);
  if (found?.kind !== 'start') throw new Error(`${printerId} starts nothing`);
  return found;
}

describe('the player decides for every ready printer (rethink spec 7)', () => {
  it('Mittens and Tom ready together, one plate left on the row: Mittens takes it, Tom walks on (7.4)', () => {
    const mittens = printer('Mittens', { queueIds: ['Day'] });
    const tom = printer('Tom', { queueIds: ['Day'] });
    const clips = row('Day', ['Feather clips x24'], 24, { group: 1 });
    const handles = row('Day', ['Wand handles x10'], 10, { group: 2 });
    const decisions = decide(input(at('10:00'), [tom, mittens], [queue('Day', [clips, handles])]));
    expect(starts(decisions)).toEqual({ mittens: 'Feather clips x24', tom: 'Wand handles x10' });
  });

  it('Whiskers takes the last 4 handles of the order from Night, so Mittens finds none in Day (shared counter 5.5)', () => {
    const whiskers = printer('Whiskers', { queueIds: ['Night'] });
    const mittens = printer('Mittens', { queueIds: ['Day'] });
    const night = orderRow('Night', ['Wand handles x6'], 'wands', 4);
    const day = orderRow('Day', ['Wand handles x6'], 'wands', 4);
    const clips = () => row('Day', ['Feather clips x24'], 24, { group: 2 });
    const decisions = decide(
      input(
        at('10:00'),
        [whiskers, mittens],
        [queue('Night', [night, { ...clips(), queueId: 'Night' }]), queue('Day', [day, clips()])],
        { orders: { wands: 'active' } },
      ),
    );
    expect(Object.values(starts(decisions)).sort()).toEqual([
      'Feather clips x24',
      'Wand handles x6',
    ]);
  });

  it('of Whiskers in Night and Mittens in Day, one takes the order’s last 4 handles; the other hears they were taken (shared counter 9.4)', () => {
    const whiskers = printer('Whiskers', { queueIds: ['Night'] });
    const mittens = printer('Mittens', { queueIds: ['Day'] });
    const night = orderRow('Night', ['Wand handles x6'], 'wands', 4);
    const day = orderRow('Day', ['Wand handles x6'], 'wands', 4);
    const decisions = decide(
      input(at('10:00'), [whiskers, mittens], [queue('Night', [night]), queue('Day', [day])], {
        orders: { wands: 'active' },
      }),
    );
    expect(decisions.map((one) => one.kind).sort()).toEqual(['nothing', 'start']);
    expect(decisions.find((one) => one.kind === 'nothing')).toMatchObject({ why: 'taken' });
  });

  it('Tom, cleared at 12:15, takes the variant that ends with Whiskers in the visit at 16:45 (7.3a)', () => {
    const tom = printer('Tom', { queueIds: ['Day'] });
    const handles = row('Day', ['Wand handles x6', 'Wand handles x10'], 30);
    const decisions = decide(
      input(at('12:15'), [tom], [queue('Day', [handles])], {
        location: { visits: [visit('16:45')] },
      }),
    );
    const start = startOf(decisions, 'tom');
    expect(start.plateId).toBe('Wand handles x10');
    expect(start.rule).toBe('planned_visit');
    expect(start.withPrinterIds).toEqual(['whiskers']);
  });

  it('three printers ready at once after a block: the common end puts all three into one visit (rule 2)', () => {
    const whiskers = printer('Whiskers', { queueIds: ['Day'] });
    const mittens = printer('Mittens', { queueIds: ['Day'] });
    const tom = printer('Tom', { queueIds: ['Day'], profileId: KITTEN, startS: 0.5 * H });
    const handles = row(
      'Day',
      ['Wand handles x6', 'Wand handles x10', 'Wand handles x8 (Kitten)'],
      30,
    );
    const decisions = decide(
      input(at('07:00'), [whiskers, mittens, tom], [queue('Day', [handles])]),
    );
    expect(starts(decisions)).toEqual({
      whiskers: 'Wand handles x10',
      mittens: 'Wand handles x10',
      tom: 'Wand handles x8 (Kitten)',
    });
    expect(startOf(decisions, 'tom').rule).toBe('common_end');
    expect(startOf(decisions, 'tom').withPrinterIds.sort()).toEqual(['mittens', 'whiskers']);
  });

  it('on a tie of how many share the visit, the smaller spread of their ends wins', () => {
    const plates = [
      plate('Two hours', 2, { [HANDLE]: 5 }),
      plate('Three hours', 3, { [HANDLE]: 5 }),
      plate('Two twenty', 2 + 20 / 60, { [HANDLE]: 5 }, { profileId: KITTEN }),
      plate('Three (Kitten)', 3, { [HANDLE]: 5 }, { profileId: KITTEN }),
    ];
    const whiskers = printer('Whiskers', { queueIds: ['Day'] });
    const mittens = printer('Mittens', { queueIds: ['Day'], profileId: KITTEN });
    const handles = row('Day', ['Two hours', 'Three hours', 'Two twenty', 'Three (Kitten)'], 30);
    const decisions = decide(
      input(at('09:00'), [whiskers, mittens], [queue('Day', [handles])], { plates }),
    );
    expect(starts(decisions)).toEqual({ whiskers: 'Three hours', mittens: 'Three (Kitten)' });
  });

  it('a printer under a block that ends at 07:00 with a 20 min lead: nothing at 06:30, a start at 06:40', () => {
    const block = {
      endsAt: at('07:00'),
      preheatS: 20 * MIN,
      autoStart: true,
      measurementsAllowed: false,
    };
    const luna = printer('Luna', { queueIds: ['Day'], block });
    const queues = [queue('Day', [row('Day', ['Feather clips x24'], 24)])];
    expect(decide(input(at('06:30'), [luna], queues))).toEqual([]);
    const start = startOf(decide(input(at('06:40'), [luna], queues)), 'luna');
    expect([start.heatAt, start.printAt, start.blockEndsAt]).toEqual([
      at('06:40'),
      at('07:00'),
      at('07:00'),
    ]);
    expect(start.awaitsConfirmation).toEqual([]);
  });

  it('a block that does not start by itself: the start waits for a person (10.4)', () => {
    const block = {
      endsAt: at('07:00'),
      preheatS: 20 * MIN,
      autoStart: false,
      measurementsAllowed: false,
    };
    const luna = printer('Luna', { queueIds: ['Day'], block });
    const plates = [
      plate('Feather clips x24', 1.75, { 'feather-clip': 24 }, { confirm: ['pause_change'] }),
    ];
    const queues = [queue('Day', [row('Day', ['Feather clips x24'], 24)])];
    const start = startOf(decide(input(at('06:45'), [luna], queues, { plates })), 'luna');
    expect(start.awaitsConfirmation).toEqual(['pause_change', 'block']);
  });

  it('adds what the printer’s filament needs a person for, asked for the row and the plate (6.5a)', () => {
    const asked: string[] = [];
    const luna = printer('Luna', {
      queueIds: ['Day'],
      asksFilament: true,
      confirms: (_row, plateId) => {
        asked.push(plateId);
        return ['filament_not_linked'];
      },
    });
    const queues = [queue('Day', [row('Day', ['Wand handles x10'], 10)])];
    const start = startOf(decide(input(at('10:00'), [luna], queues)), 'luna');
    expect(start.awaitsConfirmation).toEqual(['filament_not_linked']);
    expect(asked).toEqual(['Wand handles x10']);
  });

  describe('a bed measurement in front of the plate (10.6, bed level 6.2 to 6.7)', () => {
    const need = { due: true, forced: false, expectedS: 20 * MIN, heatUpS: 10 * MIN };
    const queues = [queue('Day', [row('Day', ['Wand handles x10'], 10)])];
    const where = { location: { visits: [visit('16:45')] } };

    it('a due one goes first when the plate still lands in the same visit', () => {
      const tom = printer('Tom', { queueIds: ['Day'], measurement: need });
      const start = startOf(decide(input(at('12:15'), [tom], queues, where)), 'tom');
      expect(start.measurementFirst).toEqual({ endsAt: at('12:45'), forced: false });
      expect(start.endsAt).toEqual(at('16:45'));
    });

    it('a due one stays out when the plate would miss the visit', () => {
      const tom = printer('Tom', { queueIds: ['Day'], measurement: need });
      const start = startOf(decide(input(at('12:50'), [tom], queues, where)), 'tom');
      expect(start.measurementFirst).toBeNull();
      expect(start.endsAt).toEqual(at('16:50'));
    });

    it('a forced one goes first anyway', () => {
      const tom = printer('Tom', { queueIds: ['Day'], measurement: { ...need, forced: true } });
      const start = startOf(decide(input(at('12:50'), [tom], queues, where)), 'tom');
      expect(start.measurementFirst).toEqual({ endsAt: at('13:20'), forced: true });
    });

    it('never inside a block that forbids measurements', () => {
      const block = {
        endsAt: at('13:00'),
        preheatS: 20 * MIN,
        autoStart: true,
        measurementsAllowed: false,
      };
      const tom = printer('Tom', {
        queueIds: ['Day'],
        block,
        measurement: { ...need, forced: true },
      });
      const start = startOf(decide(input(at('12:50'), [tom], queues, where)), 'tom');
      expect(start.measurementFirst).toBeNull();
    });
  });

  it('nothing fits: the decision says it was the spool', () => {
    const mittens = printer('Mittens', { queueIds: ['Day'], takes: () => false });
    const [decision] = decide(
      input(at('10:00'), [mittens], [queue('Day', [row('Day', ['Wand handles x10'], 10)])]),
    );
    expect(decision).toMatchObject({ kind: 'nothing', printerId: 'mittens', why: 'colour' });
  });
});

describe('printers ready together at the end of the day (spec 7.3, ends without people)', () => {
  it('the plates that end nearest the morning visit go first, while their row lasts', () => {
    const night = queue(
      'Night',
      [
        row('Night', ['Laser mouse x4'], 16, { group: 1, position: 1 }),
        row('Night', ['Post base'], 2, { group: 1, position: 2 }),
      ],
      { ends: 'away' },
    );
    const cats = ['Luna', 'Mittens', 'Tom'].map((name) => printer(name, { queueIds: ['Night'] }));
    const decisions = decide(input(at('17:30'), cats, [night]));
    // The post base ends at 07:30, the mice at 00:30; one morning visit clears them all.
    expect(starts(decisions)).toEqual({
      luna: 'Post base',
      mittens: 'Post base',
      tom: 'Laser mouse x4',
    });
    expect(startOf(decisions, 'luna').rule).toBe('common_end');
  });
});

describe('printers ready together take the longest variant of a row (rethink spec 7.3d)', () => {
  it('Whiskers and Mittens free at 08:00 share one visit for x10, not the tighter x6', () => {
    // Mittens starts 20 minutes later. x6 would be ready at 10:30 and 10:50, x10 at 12:00 and 12:20;
    // people are here until 18:00, so x10 stands for the row for both.
    const whiskers = printer('Whiskers', { queueIds: ['Day'] });
    const mittens = printer('Mittens', { queueIds: ['Day'], startS: 20 * MIN });
    const day = queue('Day', [row('Day', ['Wand handles x6', 'Wand handles x10'], 30)]);
    const decisions = decide(input(at('08:00'), [whiskers, mittens], [day]));
    expect(starts(decisions)).toEqual({
      whiskers: 'Wand handles x10',
      mittens: 'Wand handles x10',
    });
    for (const id of ['whiskers', 'mittens']) {
      const start = startOf(decisions, id);
      expect(start.rule).toBe('common_end');
      expect(start.visitAt).toEqual(at('12:20'));
      expect(start.others).toEqual([
        expect.objectContaining({ plateId: 'Wand handles x6', why: 'shorter' }),
      ]);
    }
  });
});
