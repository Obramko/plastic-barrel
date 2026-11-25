import { describe, expect, it } from 'vitest';
import { presenceEndOf } from '../queue-walk.ts';
import {
  at,
  BASE,
  CLIP,
  H,
  HANDLE,
  input,
  location,
  MOUSE,
  plate,
  printer,
  queue,
  row,
} from './fixtures.ts';
import { type ForecastInput, playForward } from './forecast.ts';
import { decide } from './player.ts';

const plates = [
  plate('Two hours', 2, { [HANDLE]: 10 }),
  plate('Scratching post', 2.5, { [BASE]: 1 }),
  plate('Feather clips', 1, { [CLIP]: 24 }),
  plate('Wand caps', 1, { [HANDLE]: 12 }),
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

  it('one group with a long row and two short ones: the long row gets plates over the day', () => {
    // A farm of seven cats on three profiles, as a farm looked on 25 November. A Manual row of laser
    // mice comes first; the Day queue holds one group: scratching posts (1.8 to 2.7 h) first, then
    // wand caps and feather clips (about an hour). The printers are cleared a minute and a half
    // apart from 08:46, start in 13 minutes, the visit tolerance is 45 minutes. A short plate ends
    // before the last busy printer is cleared, so a planned visit follows it; a post ends after all
    // of them, and until 25 November that alone made it lose every choice.
    const kinds = { tabby: 0, kitten: 1, sphynx: 2 } as const;
    const hours = (h: [number, number, number]) => h;
    const rows: Array<[string, string, number, [number, number, number]]> = [
      ['manual', MOUSE, 9, hours([1.46, 1.58, 1.28])],
      ['post', BASE, 1, hours([2.69, 2.3, 1.77])],
      ['caps', HANDLE, 10, hours([1.45, 1.13, 1.06])],
      ['clips', CLIP, 5, hours([0.98, 0.85, 0.84])],
    ];
    const farmPlates = rows.flatMap(([name, part, count, h]) =>
      Object.entries(kinds).map(([profile, index]) =>
        plate(`${name} ${profile}`, h[index] ?? 1, { [part]: count }, { profileId: profile }),
      ),
    );
    const variants = (name: string) => Object.keys(kinds).map((profile) => `${name} ${profile}`);
    const manual = queue('Manual', [
      row('Manual', variants('manual'), 63, {
        targets: { [MOUSE]: 126 },
        progress: { [MOUSE]: { target: 126, made: 0, printing: 63, left: 63 } },
      }),
    ]);
    const day = queue(
      'Day',
      [
        row('Day', variants('post'), 500, {
          targets: { [BASE]: 500 },
          progress: { [BASE]: { target: 500, made: 0, printing: 0, left: 500 } },
        }),
        row('Day', variants('caps'), 500),
        row('Day', variants('clips'), 500, {
          targets: { [CLIP]: 500 },
          progress: { [CLIP]: { target: 500, made: 0, printing: 0, left: 500 } },
        }),
      ],
      { ends: 'here', position: 2 },
    );
    const cats: Array<[string, keyof typeof kinds]> = [
      ['Whiskers', 'sphynx'],
      ['Mittens', 'sphynx'],
      ['Tom', 'sphynx'],
      ['Luna', 'tabby'],
      ['Oscar', 'tabby'],
      ['Simba', 'kitten'],
      ['Nala', 'kitten'],
    ];
    const printers = cats.map(([name, profile]) =>
      printer(name, {
        profileId: profile,
        kind: profile,
        startS: 13 * 60,
        queueIds: ['Manual', 'Day'],
      }),
    );
    const presence = [
      { from: at('06:00'), to: at('19:00') },
      { from: at('06:00', 1), to: at('19:00', 1) },
    ];
    const snapshot = input(at('07:30'), printers, [manual, day], {
      plates: farmPlates,
      location: { presence, presenceEnd: at('19:00'), toleranceS: 45 * 60 },
    });
    const result = playForward({
      ...snapshot,
      busy: new Map(
        cats.map(([name], index) => [
          name.toLowerCase(),
          new Date(at('08:46').getTime() + index * 90_000),
        ]),
      ),
      until: at('19:00'),
      clearedAt: (_locationId, readyAt) => {
        const window = presence.find((w) => w.to >= readyAt);
        if (window === undefined) return null;
        return new Date(Math.max(readyAt.getTime(), window.from.getTime()));
      },
      presenceEndAt: (_locationId, moment) =>
        presenceEndOf(presence, moment, at('22:00', moment.getUTCDate() - 24)),
    });
    const posts = result.starts.filter((start) => start.rowId === day.rows[0]?.id);
    expect(posts.length).toBeGreaterThanOrEqual(8);
  });
});
