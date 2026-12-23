import { describe, expect, it } from 'vitest';
import type { ConditionGroup, ConditionNode } from '../queue-conditions.ts';
import { conditionsShort, namesWithTeams } from '../queue-conditions-text.ts';
import { misfitSpool, nothingSentence, passedOverText } from './explain.ts';
import { at, input, MIN, printer, queue, row } from './fixtures.ts';
import type { Decision, PlannedVisitTime } from './model.ts';
import { decide } from './player.ts';

function visit(time: string, dayOffset = 0, printerIds = ['mittens']): PlannedVisitTime {
  const opens = at(time, dayOffset);
  return {
    at: opens,
    opensAt: opens,
    latestAt: new Date(opens.getTime() + 30 * MIN * 1000),
    printerIds,
  };
}

const sentences = (decisions: Decision[]) => decisions.map((d) => d.sentence);

describe('one sentence for every decision (rethink spec 12.1)', () => {
  it('a plate that lands in a planned visit', () => {
    const whiskers = printer('Whiskers', { queueIds: ['Day'] });
    const queues = [queue('Day', [row('Day', ['Wand handles x10'], 10)])];
    const snapshot = input(at('12:40'), [whiskers], queues, {
      location: { visits: [visit('16:45')] },
    });
    expect(sentences(decide(snapshot))).toEqual([
      'Whiskers takes Wand handles x10 from Day: it ends at 16:40 with Mittens, in the visit at 16:45.',
    ]);
  });

  it('a night plate nearest the morning visit', () => {
    const luna = printer('Luna', { queueIds: ['Night'] });
    const queues = [
      queue('Night', [row('Night', ['Laser mouse x2', 'Laser mouse x4'], 8)], { ends: 'away' }),
    ];
    expect(sentences(decide(input(at('22:00'), [luna], queues)))).toEqual([
      'Luna takes Laser mouse x4 from Night: it ends at 05:00, nearest the visit at 08:00.',
    ]);
  });

  it('the order decides', () => {
    // Two variants of one length: neither stands for the row alone (7.3d).
    const tom = printer('Tom', { queueIds: ['The rest'] });
    const queues = [
      queue('The rest', [row('The rest', ['Wand handles x10', 'Laser mouse x2'], 30)]),
    ];
    expect(sentences(decide(input(at('09:00'), [tom], queues)))).toEqual([
      'Tom takes Wand handles x10 from The rest: it ends at 13:00, first in its row.',
    ]);
  });

  it('the longest variant of the row while people are here (7.3d)', () => {
    const tom = printer('Tom', { queueIds: ['The rest'] });
    const queues = [
      queue('The rest', [row('The rest', ['Feather clips x24', 'Wand handles x10'], 30)]),
    ];
    expect(sentences(decide(input(at('09:00'), [tom], queues)))).toEqual([
      'Tom takes Wand handles x10 from The rest: it ends at 13:00, the longest while people are here.',
    ]);
  });

  it('the longest variant of the row that lands in a visit (7.3d)', () => {
    const tom = printer('Tom', { queueIds: ['The rest'] });
    const queues = [
      queue('The rest', [row('The rest', ['Wand handles x6', 'Wand handles x10'], 30)]),
    ];
    const visits = [visit('10:30'), visit('12:15')];
    expect(sentences(decide(input(at('08:00'), [tom], queues, { location: { visits } })))).toEqual([
      'Tom takes Wand handles x10 from The rest: it ends at 12:00 with Mittens, in the visit at 12:15, the longest that lands in a visit.',
    ]);
  });

  it('the only plate that fits', () => {
    const tom = printer('Tom', { queueIds: ['The rest'] });
    const queues = [queue('The rest', [row('The rest', ['Feather clips x24'], 30)])];
    expect(sentences(decide(input(at('09:00'), [tom], queues)))).toEqual([
      'Tom takes Feather clips x24 from The rest: it ends at 10:45, the only plate that fits.',
    ]);
  });

  it('a common end of printers ready together', () => {
    const whiskers = printer('Whiskers', { queueIds: ['Day'] });
    const tom = printer('Tom', { queueIds: ['Day'] });
    const queues = [queue('Day', [row('Day', ['Wand handles x6'], 30)])];
    expect(sentences(decide(input(at('07:00'), [whiskers, tom], queues)))).toEqual([
      'Tom takes Wand handles x6 from Day: it ends at 09:30, in one visit with Whiskers at 09:30.',
      'Whiskers takes Wand handles x6 from Day: it ends at 09:30, in one visit with Tom at 09:30.',
    ]);
  });

  it('a common end of the longest variants while people are here (7.3d)', () => {
    const whiskers = printer('Whiskers', { queueIds: ['Day'] });
    const tom = printer('Tom', { queueIds: ['Day'] });
    const queues = [queue('Day', [row('Day', ['Wand handles x6', 'Wand handles x10'], 30)])];
    expect(sentences(decide(input(at('07:00'), [whiskers, tom], queues)))).toEqual([
      'Tom takes Wand handles x10 from Day: it ends at 11:00, in one visit with Whiskers at 11:00, the longest while people are here.',
      'Whiskers takes Wand handles x10 from Day: it ends at 11:00, in one visit with Tom at 11:00, the longest while people are here.',
    ]);
  });

  it('nothing fits the spool', () => {
    const whiskers = printer('Whiskers', { queueIds: ['Day'], takes: () => false });
    const queues = [queue('Day', [row('Day', ['Wand handles x10'], 10)])];
    expect(sentences(decide(input(at('10:00'), [whiskers], queues)))).toEqual([
      "Nothing in Whiskers's queues fits its white PLA.",
    ]);
  });

  it('nothing passes the conditions, and nothing at all', () => {
    const tom = printer('Tom', { queueIds: ['Day'] });
    const day = [queue('Day', [row('Day', ['Post base'], 2)], { ends: 'here' })];
    expect(sentences(decide(input(at('17:00'), [tom], day)))).toEqual([
      "Nothing in Tom's queues passes their conditions now.",
    ]);
    expect(sentences(decide(input(at('17:00'), [tom], [queue('Day', [])])))).toEqual([
      "Tom's queues hold nothing to print.",
    ]);
  });

  it('a queue passed over says why', () => {
    const location = { presenceEnd: at('18:00'), zone: 'UTC' };
    const day = queue('Day', [], { ends: 'here' });
    const night = queue('Night', [], { ends: 'away' });
    const tried = {
      printAt: at('17:00'),
      endsAt: at('19:00'),
      readyAt: at('19:00'),
      result: { pass: false, children: [{ pass: false }] },
    };
    expect(passedOverText({ queueId: 'Day', why: 'conditions', tried }, day, location)).toBe(
      'Day: no plate ends before people leave at 18:00.',
    );
    expect(passedOverText({ queueId: 'Night', why: 'conditions', tried }, night, location)).toBe(
      'Night: every plate ends before people leave at 18:00.',
    );
    expect(passedOverText({ queueId: 'Day', why: 'empty' }, day, location)).toBe('Day: empty.');
    expect(
      passedOverText({ queueId: 'Day', why: 'conditions', tried }, day, {
        ...location,
        presenceEnd: null,
      }),
    ).toBe('Day: nobody is expected for the rest of the day.');
  });

  it('a queue passed over for who is on shift names the line and who is there (queue who is on shift spec)', () => {
    const tom = printer('Tom', { queueIds: ['Barsik’s evening', 'Day'] });
    const people = [
      { userId: 'barsik', from: at('16:00'), to: at('22:00') },
      { userId: 'murka', from: at('08:00'), to: at('21:00') },
    ];
    const names = new Map([
      ['barsik', 'Barsik'],
      ['murka', 'Murka'],
      ['sokil', 'Sokil'],
    ]);
    const say = (shift: Partial<Record<'only' | 'notOnly' | 'someOf' | 'noneOf', string[]>>) => {
      const evening = queue(
        'Barsik’s evening',
        [row('Barsik’s evening', ['Feather clips x24'], 24)],
        {
          shift: { only: [], notOnly: [], someOf: [], noneOf: [], ...shift },
        },
      );
      const snapshot = input(at('18:45'), [tom], [evening, queue('Day', [])], {
        location: { people },
      });
      const [decision] = decide(snapshot);
      const passed = decision?.passedOver[0];
      if (passed === undefined) throw new Error('nothing passed over');
      return passedOverText(passed, evening, { presenceEnd: null, zone: 'UTC' }, names);
    };
    expect(say({ only: ['barsik'] })).toBe(
      'Barsik’s evening: no plate is ready while only Barsik is here; Murka is here at 20:30.',
    );
    expect(say({ someOf: ['sokil'] })).toBe(
      'Barsik’s evening: Sokil is not here when a plate is ready at 20:30.',
    );
    expect(say({ noneOf: ['murka'] })).toBe(
      'Barsik’s evening: Murka is here when a plate is ready at 20:30.',
    );
    expect(say({ notOnly: ['barsik', 'murka'] })).toBe(
      'Barsik’s evening: nobody but Barsik and Murka is here when a plate is ready at 20:30.',
    );
  });
});

describe('sentences for a tree of AND, OR and NOT (queue condition groups spec)', () => {
  const and = (...children: ConditionNode[]): ConditionGroup => ({
    type: 'group',
    op: 'and',
    not: false,
    children,
  });
  const or = (...children: ConditionNode[]): ConditionGroup => ({
    type: 'group',
    op: 'or',
    not: false,
    children,
  });
  // (Sat, Sun and while someone is here) or (Mon–Fri and only Murka). 24 November 2026 is a Tuesday.
  const weekendTree = or(
    and({ type: 'days', not: false, days: [6, 7] }, { type: 'here', not: false }),
    and(
      { type: 'days', not: false, days: [1, 2, 3, 4, 5] },
      { type: 'only', not: false, userIds: ['murka'] },
    ),
  );
  const names = new Map([
    ['barsik', 'Barsik'],
    ['murka', 'Murka'],
  ]);
  const tom = printer('Tom', { queueIds: ['Weekend', 'Day'] });
  const say = (conditions: ConditionGroup, people: { userId: string; from: Date; to: Date }[]) => {
    const weekend = queue('Weekend', [row('Weekend', ['Feather clips x24'], 24)], { conditions });
    const snapshot = input(at('18:45'), [tom], [weekend, queue('Day', [])], {
      location: { people },
    });
    const [decision] = decide({ ...snapshot, personNames: names });
    if (decision === undefined) throw new Error('no decision');
    const passed = decision.passedOver[0];
    return {
      decision,
      passed:
        passed === undefined
          ? null
          : passedOverText(passed, weekend, { presenceEnd: at('18:00'), zone: 'UTC' }, names),
    };
  };
  const barsikAndMurka = [
    { userId: 'barsik', from: at('16:00'), to: at('22:00') },
    { userId: 'murka', from: at('08:00'), to: at('21:00') },
  ];

  it('the owner’s example: a clause per branch of the OR', () => {
    expect(say(weekendTree, barsikAndMurka).passed).toBe(
      'Weekend: Sat, Sun and while someone is here — it is Tuesday; Mon–Fri and only Murka — Barsik is here too at 20:30.',
    );
  });

  it('at most three branches, then +N', () => {
    const day = (d: number): ConditionNode => ({ type: 'days', not: false, days: [d] });
    expect(say(or(day(1), day(3), day(4), day(5), day(6)), barsikAndMurka).passed).toBe(
      'Weekend: Mon — it is Tuesday; Wed — it is Tuesday; Thu — it is Tuesday; +2.',
    );
  });

  it('a failed NOT says what held', () => {
    const murka = [{ userId: 'murka', from: at('16:00'), to: at('22:00') }];
    expect(say(and({ type: 'only', not: true, userIds: ['murka'] }), murka).passed).toBe(
      'Weekend: only Murka is here at 20:30.',
    );
    expect(say(and({ type: 'days', not: true, days: [2] }), murka).passed).toBe(
      'Weekend: it prints only on Tue.',
    );
  });

  it('Days of the week and Window have clauses of their own', () => {
    const location = { presenceEnd: null, zone: 'UTC' };
    const sunday = queue('Weekend', [], { days: [6, 7] });
    // A 14-hour scratching post from Sunday 22:00.
    const tried = (printAt: Date, endsAt: Date) => ({
      printAt,
      endsAt,
      readyAt: endsAt,
      result: { pass: false, children: [{ pass: false }] },
    });
    expect(
      passedOverText(
        { queueId: 'Weekend', why: 'conditions', tried: tried(at('22:00', 5), at('12:00', 6)) },
        sunday,
        location,
      ),
    ).toBe('Weekend: it runs into Monday.');
    const december = new Date('2026-12-01T08:00:00Z');
    const later = queue('Later', [], { from: december });
    expect(
      passedOverText(
        { queueId: 'Later', why: 'conditions', tried: tried(at('18:45'), at('20:30')) },
        later,
        location,
      ),
    ).toBe('Later: it would start before 1 December 08:00.');
    const early = queue('Early', [], { to: at('20:00') });
    expect(
      passedOverText(
        { queueId: 'Early', why: 'conditions', tried: tried(at('18:45'), at('20:30')) },
        early,
        location,
      ),
    ).toBe('Early: it would end after 24 November 20:00.');
  });

  it('a start through an OR names the branch it passed through', () => {
    const murka = [{ userId: 'murka', from: at('16:00'), to: at('22:00') }];
    expect(say(weekendTree, murka).decision.sentence).toMatch(
      /^Tom takes Feather clips x24 from Weekend \(Mon–Fri and only Murka\): /,
    );
    expect(say(and(), murka).decision.sentence).toMatch(
      /^Tom takes Feather clips x24 from Weekend: /,
    );
  });
});

describe('sentences that name a team (teams spec)', () => {
  const evening = { id: 't-evening', name: 'Evening', userIds: ['barsik', 'murka', 'sokil'] };
  const names = new Map([
    ['barsik', 'Barsik'],
    ['ginger', 'Ginger'],
    ['luna', 'Luna'],
  ]);
  const say = (leaf: ConditionNode, here: string[], teams = [evening]) => {
    const whiskers = printer('Whiskers', { queueIds: ['Evening work', 'Day'] });
    const work = queue('Evening work', [row('Evening work', ['Feather clips x24'], 24)], {
      conditions: { type: 'group', op: 'and', not: false, children: [leaf] },
      teams,
    });
    const people = here.map((userId) => ({ userId, from: at('16:00'), to: at('22:00') }));
    const [decision] = decide(
      input(at('18:45'), [whiskers], [work, queue('Day', [])], { location: { people } }),
    );
    const passed = decision?.passedOver[0];
    return passed === undefined
      ? null
      : passedOverText(passed, work, { presenceEnd: null, zone: 'UTC' }, names);
  };
  const team = { not: false, userIds: [], teamIds: [evening.id] };

  it('names the team and the person who is not in it', () => {
    expect(say({ type: 'only', ...team }, ['barsik', 'ginger'])).toBe(
      'Evening work: no plate is ready while only team Evening is here; Ginger is here at 20:30.',
    );
    expect(say({ type: 'only', ...team }, ['barsik'])).toBeNull();
  });

  it('says that nobody of the team is here', () => {
    expect(say({ type: 'someOf', ...team }, ['ginger'])).toBe(
      'Evening work: none of team Evening is here when a plate is ready at 20:30.',
    );
  });

  it('names who of the team is here', () => {
    expect(say({ type: 'noneOf', ...team }, ['barsik', 'ginger'])).toBe(
      'Evening work: Barsik is here when a plate is ready at 20:30.',
    );
  });

  it('counts a team as one name in the short form', () => {
    const all = namesWithTeams(names, [evening]);
    const short = (userIds: string[]) =>
      conditionsShort({ type: 'only', ...team, userIds }, 'UTC', all);
    expect(short(['luna'])).toBe('only team Evening and Luna');
    expect(short(['luna', 'ginger'])).toBe('only team Evening, Luna +1');
  });
});

describe('the heads that did not take a plate (untracked filament per head 10.4)', () => {
  const white = { tool: 0, empty: false, spool: { material: 'PLA', colour: 'white' } };
  const orange = { tool: 1, empty: false, spool: { material: 'PLA', colour: 'orange' } };
  const emptied = { tool: 1, empty: true, spool: null };
  const tiger = (heads: (typeof white | typeof emptied)[] | undefined) =>
    printer('Tiger', heads === undefined ? {} : { heads });
  const nothing = (misfits?: number[]) => ({
    kind: 'nothing' as const,
    printerId: 'tiger',
    why: 'colour' as const,
    passedOver: [
      { queueId: 'Day', why: 'colour' as const, ...(misfits === undefined ? {} : { misfits }) },
      { queueId: 'Night', why: 'empty' as const },
    ],
    sentence: '',
  });

  it('names the head and what is on it', () => {
    expect(nothingSentence(nothing([1]), tiger([white, orange]))).toBe(
      "Nothing in Tiger's queues fits its T1 orange PLA.",
    );
    expect(nothingSentence(nothing([0, 1]), tiger([white, orange]))).toBe(
      "Nothing in Tiger's queues fits its T0 white PLA; T1 orange PLA.",
    );
  });

  it('says which head is empty', () => {
    expect(nothingSentence(nothing([1]), tiger([white, emptied]))).toBe(
      "Nothing in Tiger's queues can print: T1 is empty.",
    );
    expect(nothingSentence(nothing([0, 1]), tiger([white, emptied]))).toBe(
      "Nothing in Tiger's queues fits its T0 white PLA, and T1 is empty.",
    );
  });

  it('a printer with one head reads as before', () => {
    expect(nothingSentence(nothing(), tiger(undefined))).toBe(
      "Nothing in Tiger's queues fits its white PLA.",
    );
  });

  it('gives the narrowed spool and the empty heads of every queue passed over', () => {
    expect(misfitSpool(tiger([white, emptied]), nothing([0, 1]).passedOver)).toEqual({
      spool: { material: 'T0 white PLA', colour: null },
      emptyTools: [1],
    });
    expect(misfitSpool(tiger(undefined), nothing().passedOver)).toEqual({
      spool: { material: 'PLA', colour: 'white' },
      emptyTools: [],
    });
  });
});
