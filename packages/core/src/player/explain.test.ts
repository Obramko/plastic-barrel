import { describe, expect, it } from 'vitest';
import { passedOverText } from './explain.ts';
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
    const tom = printer('Tom', { queueIds: ['The rest'] });
    const queues = [
      queue('The rest', [row('The rest', ['Feather clips x24', 'Wand handles x10'], 30)]),
    ];
    expect(sentences(decide(input(at('09:00'), [tom], queues)))).toEqual([
      'Tom takes Feather clips x24 from The rest: it ends at 10:45, first in its row.',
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
    const queues = [queue('Day', [row('Day', ['Wand handles x6', 'Wand handles x10'], 30)])];
    expect(sentences(decide(input(at('07:00'), [whiskers, tom], queues)))).toEqual([
      'Tom takes Wand handles x6 from Day: it ends at 09:30, in one visit with Whiskers at 09:30.',
      'Whiskers takes Wand handles x6 from Day: it ends at 09:30, in one visit with Tom at 09:30.',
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
    expect(passedOverText({ queueId: 'Day', why: 'conditions' }, day, location)).toBe(
      'Day: no plate ends before people leave at 18:00.',
    );
    expect(passedOverText({ queueId: 'Night', why: 'conditions' }, night, location)).toBe(
      'Night: every plate ends before people leave at 18:00.',
    );
    expect(passedOverText({ queueId: 'Day', why: 'empty' }, day, location)).toBe('Day: empty.');
    expect(
      passedOverText({ queueId: 'Day', why: 'conditions' }, day, {
        ...location,
        presenceEnd: null,
      }),
    ).toBe('Day: nobody is expected for the rest of the day.');
  });
});
