import { describe, expect, it } from 'vitest';
import { presenceEndOf } from '../queue-walk.ts';
import { at, H, HANDLE, input, location, MOUSE, plate, printer, queue, row } from './fixtures.ts';
import { type ForecastInput, playForward } from './forecast.ts';
import { decide } from './player.ts';

const plates = [
  plate('Two hours', 2, { [HANDLE]: 10 }),
  plate('Laser mouse x4', 7, { [MOUSE]: 4 }),
];

/** A visit takes a plate when it is ready inside presence, else at the next window's start. */
function forecast(
  now: Date,
  printers: ReturnType<typeof printer>[],
  queues: ReturnType<typeof queue>[],
  until: Date,
): ForecastInput {
  const where = location();
  return {
    ...input(now, printers, queues, { plates }),
    busy: new Map(),
    until,
    clearedAt: (_locationId, readyAt) => {
      const window = where.presence.find((w) => w.to >= readyAt);
      if (window === undefined) return null;
      return new Date(Math.max(readyAt.getTime(), window.from.getTime()));
    },
    presenceEndAt: (_locationId, moment) =>
      presenceEndOf(
        where.presence,
        moment,
        new Date(Date.UTC(moment.getUTCFullYear(), moment.getUTCMonth(), moment.getUTCDate() + 1)),
      ),
  };
}

describe('playing the player forward (rethink spec 11.2, 14.1a)', () => {
  it('two printers and a Day queue of six 2 h plates: the queue ends at 14:00 the same day', () => {
    const day = queue('Day', [row('Day', ['Two hours'], 60)], { ends: 'here' });
    const result = playForward(
      forecast(
        at('08:00'),
        [printer('Whiskers', { queueIds: ['Day'] }), printer('Mittens', { queueIds: ['Day'] })],
        [day],
        at('18:00', 1),
      ),
    );
    expect(result.starts).toHaveLength(6);
    expect(result.queueEnds.get('Day')).toEqual({ at: at('14:00'), plates: 6, printS: 6 * 2 * H });
  });

  it('a Night queue takes one long plate per printer per night', () => {
    const night = queue('Night', [row('Night', ['Laser mouse x4'], 16)], { ends: 'away' });
    const result = playForward(
      forecast(
        at('18:00'),
        [printer('Luna', { queueIds: ['Night'] }), printer('Tom', { queueIds: ['Night'] })],
        [night],
        at('18:00', 1),
      ),
    );
    expect(result.starts.map((s) => [s.printerId, s.printAt])).toEqual([
      ['luna', at('18:00')],
      ['tom', at('18:00')],
      ['luna', at('11:10', 1)],
      ['tom', at('11:10', 1)],
    ]);
    expect(result.queueEnds.get('Night')?.at).toEqual(at('18:10', 1));
  });

  it('each start says when a visit clears its plate: a night plate at the next morning', () => {
    const night = queue('Night', [row('Night', ['Laser mouse x4'], 16)], { ends: 'away' });
    const result = playForward(
      forecast(at('18:00'), [printer('Luna', { queueIds: ['Night'] })], [night], at('18:00', 1)),
    );
    const [first] = result.starts;
    expect(first?.readyAt).toEqual(at('01:00', 1));
    expect(first?.clearedAt).toEqual(at('08:00', 1));
  });

  it('a queue not done by the end of the forecast has no end', () => {
    const day = queue('Day', [row('Day', ['Two hours'], 1000)], { ends: 'here' });
    const result = playForward(
      forecast(at('08:00'), [printer('Whiskers', { queueIds: ['Day'] })], [day], at('18:00')),
    );
    expect(result.queueEnds.get('Day')?.at).toBeNull();
  });

  it('its first start is what decide says for a ready printer now', () => {
    const day = queue('Day', [row('Day', ['Two hours'], 60)], { ends: 'here' });
    const whiskers = printer('Whiskers', { queueIds: ['Day'] });
    const snapshot = forecast(at('09:00'), [whiskers], [day], at('18:00'));
    const [first] = playForward(snapshot).starts;
    const [now] = decide(snapshot);
    expect(now?.kind === 'start' && [now.rowId, now.plateId, now.endsAt]).toEqual([
      first?.rowId,
      first?.plateId,
      first?.endsAt,
    ]);
  });
});
