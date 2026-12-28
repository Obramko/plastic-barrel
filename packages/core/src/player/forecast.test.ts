import { describe, expect, it } from 'vitest';
import { presenceEndOf } from '../queue-walk.ts';
import type { ReadyEntry, Span } from '../visit.ts';
import type { EngineValues } from '../visits/model.ts';
import { visitsFor } from '../visits/visits.ts';
import {
  at,
  BASE,
  CLIP,
  datedRow,
  H,
  HANDLE,
  input,
  LOCATION,
  location,
  MOUSE,
  orderRow,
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

const VALUES: EngineValues = {
  toleranceS: 30 * 60,
  intervalS: 0,
  idleAllowance: 0,
  clearMinS: 0,
  clearMaxS: 0,
  spoolChangeMaxS: 0,
};

/** The farm's own visit plan over the cat room's presence, with `values`. */
function farmVisits(presence: Span[], values: Partial<EngineValues> = {}): ForecastInput['visits'] {
  return (locationId, ready, now, lastVisitAt) =>
    visitsFor({
      presence: presence.map((w) => ({ locationId, userId: null, from: w.from, to: w.to })),
      farmValues: { ...VALUES, ...values },
      people: {},
      ready,
      lastVisitAt,
      now,
    });
}

function forecast(
  now: Date,
  printers: ReturnType<typeof printer>[],
  queues: ReturnType<typeof queue>[],
  until: Date,
  values: Partial<EngineValues> = {},
): ForecastInput {
  const where = location(values.toleranceS === undefined ? {} : { toleranceS: values.toleranceS });
  return {
    ...input(now, printers, queues, { plates }),
    locations: new Map([[where.id, where]]),
    waiting: new Map(),
    until,
    visits: farmVisits(where.presence, values),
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

  it('two rows of one order of 30 handles in Day and Night print 3 plates between them (shared counter 9.2)', () => {
    const day = queue('Day', [orderRow('Day', ['Two hours'], 'wands', 30)]);
    const night = queue('Night', [orderRow('Night', ['Two hours'], 'wands', 30)]);
    const played = forecast(
      at('08:00'),
      [printer('Whiskers', { queueIds: ['Day'] }), printer('Mittens', { queueIds: ['Night'] })],
      [day, night],
      at('18:00', 1),
    );
    const result = playForward({ ...played, orders: new Map([['wands', 'active']]) });
    expect(result.starts).toHaveLength(3);
  });

  it('plays what the nearest date lacks first, then the rest (order dates spec)', () => {
    const dates = [
      { deadline: at('21:59', 4), needed: 40 },
      { deadline: null, needed: 50 },
    ];
    const day = queue('Day', [
      datedRow('Day', ['Two hours'], 'wands', { made: 40, dates }),
      datedRow(
        'Day',
        ['Feather clips'],
        'wands',
        { made: 0, dates },
        {
          targets: { [CLIP]: null },
          progress: {
            [CLIP]: {
              target: null,
              made: 0,
              printing: 0,
              left: 50,
              order: { needed: 50, made: 0, printing: 0, left: 50, dates },
            },
          },
        },
      ),
    ]);
    const played = forecast(
      at('08:00'),
      [printer('Whiskers', { queueIds: ['Day'] })],
      [day],
      at('18:00', 1),
    );
    const result = playForward({ ...played, orders: new Map([['wands', 'active']]) });
    expect(result.starts.map((start) => start.plateId)).toEqual([
      'Feather clips',
      'Feather clips',
      'Two hours',
      'Feather clips',
    ]);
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

  it('each row that still needs parts ends with its last plate, or has no end', () => {
    // Handles first, then 20 clip plates that one printer cannot finish by 18:00.
    const handles = row('Day', ['Two hours'], 20, { group: 1 });
    const clips = row('Day', ['Feather clips'], 24 * 20, { group: 2 });
    const done = row('Day', ['Two hours'], 0, { done: true });
    const day = queue('Day', [handles, clips, done], { ends: 'here' });
    const result = playForward(
      forecast(at('08:00'), [printer('Whiskers', { queueIds: ['Day'] })], [day], at('18:00')),
    );
    expect(result.rowEnds.get(handles.id)).toEqual(at('12:00'));
    expect(result.rowEnds.get(clips.id)).toBeNull();
    expect(result.rowEnds.has(done.id)).toBe(false);
  });

  it('does not plan a plate whose filament needs a person, and says the printer waits for one (6.5b)', () => {
    const asks = (name: string) =>
      printer(name, {
        queueIds: ['Day'],
        confirms: (_row, plateId) => (plateId === 'Two hours' ? ['filament_unmapped'] : []),
      });
    const unknown = row('Day', ['Two hours'], 10);
    const clips = row('Day', ['Feather clips'], 24, { group: 2 });
    const day = queue('Day', [unknown, clips]);
    const result = playForward(forecast(at('08:00'), [asks('Whiskers')], [day], at('18:00')));
    expect(new Set(result.starts.map((start) => start.rowId))).toEqual(new Set([clips.id]));
    expect(result.rowEnds.get(unknown.id)).toBeNull();
    const alone = playForward(
      forecast(at('08:00'), [asks('Whiskers')], [queue('Day', [unknown])], at('18:00')),
    );
    expect(alone.starts).toEqual([]);
    expect(alone.next.get('whiskers')).toMatchObject({
      kind: 'start',
      awaitsConfirmation: ['filament_unmapped'],
    });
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
      waiting: new Map(
        cats.map(([name], index) => [
          name.toLowerCase(),
          new Date(at('08:46').getTime() + index * 90_000),
        ]),
      ),
      until: at('19:00'),
      // Each plate cleared when it is ready, by a visit of its own: the choice alone is tested.
      visits: (locationId, ready: ReadyEntry[], now) =>
        ready
          .map((entry) => new Date(Math.max(entry.readyAt.getTime(), now.getTime())))
          .map((when, index) => ({
            locationId,
            opensAt: when,
            at: when,
            windowEndsAt: null,
            latestAt: new Date(when.getTime() + 45 * 60_000),
            userIds: [],
            printers: [
              {
                printerId: ready[index]?.id ?? '',
                action: 'clear' as const,
                readyAt: when,
                doneAt: when,
              },
            ],
          }))
          .sort((a, b) => a.at.getTime() - b.at.getTime()),
      presenceEndAt: (_locationId, moment) =>
        presenceEndOf(presence, moment, at('22:00', moment.getUTCDate() - 24)),
    });
    const posts = result.starts.filter((start) => start.rowId === day.rows[0]?.id);
    expect(posts.length).toBeGreaterThanOrEqual(8);
  });

  it('plates ready 20 minutes apart are cleared together, in one visit when the second is ready', () => {
    const day = queue('Day', [row('Day', ['Two hours'], 60)], { ends: 'here' });
    const cats = [
      printer('Whiskers', { queueIds: ['Day'] }),
      printer('Mittens', { queueIds: ['Day'] }),
    ];
    const result = playForward({
      ...forecast(at('08:30'), cats, [day], at('12:00')),
      waiting: new Map([
        ['whiskers', at('09:00')],
        ['mittens', at('09:20')],
      ]),
    });
    expect(result.visits[0]).toEqual(
      expect.objectContaining({
        locationId: 'cat-room',
        at: at('09:20'),
        printerIds: ['whiskers', 'mittens'],
      }),
    );
    expect(result.starts.slice(0, 2).map((start) => [start.printerId, start.printAt])).toEqual(
      expect.arrayContaining([
        ['whiskers', at('09:20')],
        ['mittens', at('09:20')],
      ]),
    );
  });

  it('a played visit keeps its walk: what it does at each printer and when it is done', () => {
    const day = queue('Day', [row('Day', ['Two hours'], 60)], { ends: 'here' });
    const result = playForward({
      ...forecast(at('08:30'), [printer('Whiskers', { queueIds: ['Day'] })], [day], at('12:00'), {
        clearMinS: 120,
        clearMaxS: 120,
      }),
      waiting: new Map([['whiskers', at('09:00')]]),
    });
    expect(result.visits[0]?.visit).toEqual(
      expect.objectContaining({
        at: at('09:00'),
        printers: [
          { printerId: 'whiskers', action: 'clear', readyAt: at('09:00'), doneAt: at('09:02') },
        ],
      }),
    );
  });

  it('a spool change waiting at another printer joins the first visit, once', () => {
    const day = queue('Day', [row('Day', ['Two hours'], 60)], { ends: 'here' });
    const result = playForward({
      ...forecast(at('08:30'), [printer('Whiskers', { queueIds: ['Day'] })], [day], at('14:00')),
      waiting: new Map([['whiskers', at('09:00')]]),
      // Socks paused for a spool at 08:30; the forecast does not start anything on her.
      alsoReady: [
        { id: 'socks', action: 'spool_change', readyAt: at('08:30'), locationId: 'cat-room' },
      ],
    });
    const socks = result.visits.filter((visit) => visit.printerIds.includes('socks'));
    expect(socks).toHaveLength(1);
    expect(socks[0]?.visit.printers.find((one) => one.printerId === 'socks')?.action).toBe(
      'spool_change',
    );
    expect(result.starts.some((start) => start.printerId === 'socks')).toBe(false);
  });

  it('with nothing to start, the visits are those of the plates waiting and the fixed entries', () => {
    const result = playForward({
      ...forecast(at('08:30'), [printer('Whiskers', { queueIds: [] })], [], at('14:00')),
      waiting: new Map([['whiskers', at('09:00')]]),
      alsoReady: [{ id: 'socks', action: 'check', readyAt: at('08:50'), locationId: 'cat-room' }],
    });
    expect(result.visits.map((visit) => visit.printerIds.sort())).toEqual([['socks', 'whiskers']]);
  });

  it('the interval between visits holds a plate back, and its printer waits', () => {
    const day = queue('Day', [row('Day', ['Two hours'], 60)], { ends: 'here' });
    const cats = [
      printer('Whiskers', { queueIds: ['Day'] }),
      printer('Mittens', { queueIds: ['Day'] }),
    ];
    const result = playForward({
      ...forecast(at('08:30'), cats, [day], at('12:00'), {
        toleranceS: 10 * 60,
        intervalS: 60 * 60,
      }),
      waiting: new Map([
        ['whiskers', at('09:00')],
        ['mittens', at('09:30')],
      ]),
    });
    expect(result.visits.slice(0, 2).map((visit) => [visit.at, visit.printerIds])).toEqual([
      [at('09:00'), ['whiskers']],
      [at('10:00'), ['mittens']],
    ]);
    const mittens = result.starts.find((start) => start.printerId === 'mittens');
    expect(mittens?.printAt).toEqual(at('10:00'));
  });

  it('a start that brings a visit forward to now: the visit plays now and the forecast goes on', () => {
    // A planner that leaves a lone waiting plate for later, and clears it at once when a second
    // plate comes: Mittens's start at 08:30 moves Whiskers's visit from 12:00 to 08:30 itself.
    const day = queue('Day', [row('Day', ['Two hours'], 60)], { ends: 'here' });
    const cats = [
      printer('Whiskers', { queueIds: ['Day'] }),
      printer('Mittens', { queueIds: ['Day'] }),
    ];
    const visitAt = (locationId: string, entries: ReadyEntry[], when: Date) => ({
      locationId,
      opensAt: when,
      at: when,
      windowEndsAt: null,
      latestAt: when,
      userIds: [],
      printers: entries.map((entry) => ({
        printerId: entry.id,
        action: 'clear' as const,
        readyAt: entry.readyAt,
        doneAt: when,
      })),
    });
    const result = playForward({
      ...forecast(at('08:30'), cats, [day], at('18:00')),
      waiting: new Map([['whiskers', at('08:00')]]),
      visits: (locationId, ready: ReadyEntry[], now) =>
        ready
          .map((entry) => {
            const when = ready.length < 2 ? at('12:00') : now;
            return visitAt(
              locationId,
              [entry],
              new Date(Math.max(entry.readyAt.getTime(), when.getTime())),
            );
          })
          .sort((a, b) => a.at.getTime() - b.at.getTime()),
    });
    expect(result.visits[0]).toEqual(
      expect.objectContaining({ at: at('08:30'), printerIds: ['whiskers'] }),
    );
    const whiskers = result.starts.find((start) => start.printerId === 'whiskers');
    expect(whiskers?.printAt).toEqual(at('08:30'));
    expect(result.starts).toHaveLength(6);
  });

  it('each start says when its visit clears it', () => {
    const day = queue('Day', [row('Day', ['Two hours'], 60)], { ends: 'here' });
    const result = playForward(
      forecast(at('08:00'), [printer('Whiskers', { queueIds: ['Day'] })], [day], at('13:00')),
    );
    expect(result.starts.map((start) => [start.printAt, start.clearedAt])).toEqual([
      [at('08:00'), at('10:00')],
      [at('10:00'), at('12:00')],
      [at('12:00'), at('14:00')],
    ]);
  });
});

describe('each printer’s next decision in the forecast (rethink spec 14.4)', () => {
  // Whiskers prints until 20:42; people leave at 21:00. A one-hour wand caps row and an eleven-hour
  // wand handles row share one group. Decided now, as if free, the caps end at 19:55 in the visit
  // that clears Whiskers; played forward, Whiskers is free only after that visit, when caps would
  // wait all night and the long plate ends nearest the morning visit.
  const night = [
    { from: at('08:00'), to: at('21:00') },
    { from: at('08:00', 1), to: at('18:00', 1) },
  ];
  const caps = plate('Wand caps x6', 1, { [HANDLE]: 6 });
  const long = plate('Wand handles x66', 11, { [HANDLE]: 66 });
  const day = queue(
    'Day',
    [row('Day', ['Wand caps x6'], 600), row('Day', ['Wand handles x66'], 600)],
    { ends: 'any' },
  );
  const whiskers = printer('Whiskers', { queueIds: ['Day'] });

  function evening(waiting: Map<string, Date>): ForecastInput {
    return {
      ...input(at('18:55'), [whiskers], [day], {
        plates: [caps, long],
        location: { presence: night, presenceEnd: at('21:00') },
      }),
      waiting,
      until: at('18:00', 1),
      visits: farmVisits(night),
      presenceEndAt: (_locationId, moment) =>
        presenceEndOf(night, moment, at('00:00', moment.getUTCDate() - 24 + 1)),
    };
  }

  it('a printer that prints: its first planned start, with the reasons, after the visit clears it', () => {
    const result = playForward(evening(new Map([['whiskers', at('20:42')]])));
    const first = result.starts.find((start) => start.printerId === 'whiskers');
    const next = result.next.get('whiskers');
    expect(next?.kind).toBe('start');
    if (next?.kind !== 'start') return;
    expect([next.plateId, next.printAt]).toEqual([first?.plateId, first?.printAt]);
    expect(next.plateId).toBe('Wand handles x66');
    expect(next.printAt.getTime()).toBeGreaterThanOrEqual(at('20:42').getTime());
    expect(next.sentence).toMatch(/^Whiskers takes Wand handles x66 from Day: /);
    // Decided now as if free, with the visit that clears it planned, the short caps win instead.
    const visit = { at: at('20:42'), opensAt: at('20:42'), latestAt: at('21:12') };
    const [asIfFree] = decide({
      ...evening(new Map()),
      locations: new Map([
        [
          LOCATION,
          location({
            presence: night,
            presenceEnd: at('21:00'),
            visits: [{ ...visit, printerIds: ['whiskers'] }],
          }),
        ],
      ]),
    });
    expect(asIfFree?.kind === 'start' && asIfFree.plateId).toBe('Wand caps x6');
  });

  it('a free printer: the same decision as decide now', () => {
    const snapshot = evening(new Map());
    const [now] = decide(snapshot);
    expect(playForward(snapshot).next.get('whiskers')).toEqual(now);
  });

  it('a printer the forecast starts nothing on: its first decision of nothing', () => {
    const empty = queue('Day', [], { ends: 'any' });
    const result = playForward({
      ...evening(new Map([['whiskers', at('20:42')]])),
      queues: new Map([['Day', empty]]),
    });
    expect(result.next.get('whiskers')).toBeUndefined();
    const rest = queue('Day', [row('Day', ['Wand caps x6'], 600)], { ends: 'here' });
    const late = playForward({
      ...evening(new Map([['whiskers', at('20:42')]])),
      queues: new Map([['Day', rest]]),
      until: at('23:00'),
    });
    expect(late.next.get('whiskers')).toMatchObject({ kind: 'nothing', why: 'conditions' });
  });
});

describe('the forecast asks each queue’s scheduler (rethink spec 11.6i)', () => {
  const night = () =>
    queue(
      'Night',
      [row('Night', ['Two hours', 'Laser mouse x4'], 40, { targets: { [HANDLE]: 40 } })],
      { schedulerId: 'longest-plate-first' },
    );

  it('takes an outside queue in list order and notes the situations before the end of asking', () => {
    const whiskers = printer('Whiskers', { queueIds: ['Night'] });
    const played = playForward({
      ...forecast(at('08:00'), [whiskers], [night()], at('18:00')),
      imagineUntil: at('12:00'),
    });
    expect(played.starts.map((start) => [start.plateId, start.printAt])).toEqual([
      ['Two hours', at('08:00')],
      ['Two hours', at('10:00')],
      ['Two hours', at('12:00')],
      ['Two hours', at('14:00')],
    ]);
    expect(played.situations.map((one) => one.at)).toEqual([at('08:00'), at('10:00')]);
    expect(played.situations[0]).toMatchObject({
      schedulerId: 'longest-plate-first',
      printerId: 'whiskers',
      queueIds: ['Night'],
    });
    expect([...played.listOrdered]).toHaveLength(4);
  });

  it('plays an answer, and the situations after it change their keys', () => {
    const whiskers = printer('Whiskers', { queueIds: ['Night'] });
    const base = {
      ...forecast(at('08:00'), [whiskers], [night()], at('18:00')),
      imagineUntil: at('12:00'),
    };
    const first = playForward(base);
    const situation = first.situations[0];
    if (situation === undefined) throw new Error('no situation');
    const rowId = situation.input.queues.get('Night')?.rows[0]?.id ?? '';
    const answered = playForward({
      ...base,
      answers: new Map([
        [
          situation.key,
          {
            kind: 'start',
            rowId,
            plateId: 'Laser mouse x4',
            sentence: 'Whiskers takes the longest plate.',
          },
        ],
      ]),
    });
    expect(answered.starts[0]).toMatchObject({ plateId: 'Laser mouse x4', endsAt: at('15:00') });
    expect(answered.listOrdered.has(`whiskers@${at('08:00').toISOString()}`)).toBe(false);
    const keys = new Set(first.situations.map((one) => one.key));
    expect(answered.situations.some((one) => keys.has(one.key))).toBe(false);
  });
});

describe('printers that wait for a person in the forecast', () => {
  const day = () => queue('Day', [row('Day', ['Two hours'], 60)], { ends: 'here' });

  it('a printer that needs a check starts nothing until the visit that checks it', () => {
    const result = playForward({
      ...forecast(at('08:00'), [printer('Socks', { queueIds: ['Day'] })], [day()], at('12:00')),
      held: new Map([['socks', { readyAt: at('08:30'), action: 'check', printsOnS: null }]]),
    });
    expect(result.visits[0]).toEqual(
      expect.objectContaining({ at: at('08:30'), printerIds: ['socks'] }),
    );
    expect(result.starts[0]?.printAt).toEqual(at('08:30'));
  });

  it('a print paused for a spool prints on after the spool change, then waits to be cleared', () => {
    const result = playForward({
      ...forecast(at('08:00'), [printer('Socks', { queueIds: ['Day'] })], [day()], at('12:00')),
      held: new Map([
        ['socks', { readyAt: at('08:00'), action: 'spool_change', printsOnS: H } as const],
      ]),
    });
    expect(result.visits.slice(0, 2).map((visit) => visit.visit.printers[0]?.action)).toEqual([
      'spool_change',
      'clear',
    ]);
    expect(result.visits[1]?.at).toEqual(at('09:00'));
    expect(result.starts[0]?.printAt).toEqual(at('09:00'));
  });

  it('a paused print with no known end keeps its printer for the whole forecast', () => {
    const result = playForward({
      ...forecast(at('08:00'), [printer('Socks', { queueIds: ['Day'] })], [day()], at('12:00')),
      held: new Map([
        ['socks', { readyAt: at('08:00'), action: 'look', printsOnS: null } as const],
      ]),
    });
    expect(result.visits[0]?.visit.printers[0]?.action).toBe('look');
    expect(result.starts).toEqual([]);
  });

  it('where no presence is known, a person sees to the printer when it is ready', () => {
    const result = playForward({
      ...forecast(at('08:00'), [printer('Socks', { queueIds: ['Day'] })], [day()], at('12:00')),
      visits: () => null,
      held: new Map([
        ['socks', { readyAt: at('08:00'), action: 'spool_change', printsOnS: H } as const],
      ]),
    });
    expect(result.starts[0]?.printAt).toEqual(at('09:00'));
  });

  it('a printer that measures its bed is free once the measurement ends', () => {
    const result = playForward({
      ...forecast(at('08:00'), [printer('Socks', { queueIds: ['Day'] })], [day()], at('12:00')),
      busyUntil: new Map([['socks', at('08:45')]]),
    });
    expect(result.starts[0]?.printAt).toEqual(at('08:45'));
  });
});

describe('bed measurements in the forecast (spec 10.6, bed level 6.1 to 6.5)', () => {
  /** Due a day after the last one, which was at `last`; 15 minutes of heat, 30 of probing. */
  const schedule = (last: Date, forceDays: number | null = null) => ({
    lastDoneAt: last,
    intervalDays: 1,
    forceDays,
    expectedS: 30 * 60,
    heatUpS: 15 * 60,
  });

  it('a measurement that falls due goes in front of the next plate, and the plate waits for it', () => {
    const day = queue('Day', [row('Day', ['Two hours'], 60)], { ends: 'here' });
    const result = playForward({
      ...forecast(at('08:00'), [printer('Whiskers', { queueIds: ['Day'] })], [day], at('14:00')),
      measurements: new Map([['whiskers', schedule(at('09:30', -1))]]),
    });
    expect(result.measurements).toEqual([
      { printerId: 'whiskers', from: at('10:00'), to: at('10:45'), forced: false },
    ]);
    expect(result.starts.map((start) => start.printAt)).toEqual([
      at('08:00'),
      at('10:45'),
      at('12:45'),
    ]);
  });

  it('a printer with nothing to print measures when the measurement falls due', () => {
    const night = queue('Night', [row('Night', ['Laser mouse x4'], 4)], { ends: 'away' });
    const result = playForward({
      ...forecast(at('08:00'), [printer('Luna', { queueIds: ['Night'] })], [night], at('20:00')),
      measurements: new Map([['luna', schedule(at('09:05', -1))]]),
    });
    expect(result.measurements).toEqual([
      { printerId: 'luna', from: at('09:10'), to: at('09:55'), forced: false },
    ]);
    // The looks after it go on every ten minutes from its end; the real player looks every minute.
    expect(result.starts.map((start) => start.printAt)).toEqual([at('11:05')]);
  });

  it('a measurement that was done does not come back before its interval', () => {
    const day = queue('Day', [row('Day', ['Two hours'], 60)], { ends: 'here' });
    const result = playForward({
      ...forecast(at('08:00'), [printer('Whiskers', { queueIds: ['Day'] })], [day], at('18:00')),
      measurements: new Map([['whiskers', schedule(at('07:00', -1))]]),
    });
    expect(result.measurements.map((one) => one.from)).toEqual([at('08:00')]);
  });
});

describe('a file that repeats its plate (repeated G-code design 5.6)', () => {
  const PASS = { from: 0.1, to: 0.9, filamentMm: 1000, inner: [] };
  const looped = (passes: number | null, clearsItself = true) =>
    plate('Four handles', 1, { [HANDLE]: 4 }, { repeat: { passes, ...PASS }, clearsItself });
  const played = (
    options: {
      passes?: number | null;
      clears?: boolean;
      left?: number;
      printers?: ReturnType<typeof printer>[];
      queues?: ReturnType<typeof queue>[];
    } & Partial<Omit<ForecastInput, 'printers' | 'queues'>>,
  ) => {
    const { passes = null, clears = true, left = 40, printers, queues, ...more } = options;
    const day = queue('Day', [row('Day', ['Four handles'], left)]);
    const whiskers = printer('Whiskers', { queueIds: ['Day'], startS: 600, coolingS: 1200 });
    const base = forecast(at('08:00'), printers ?? [whiskers], queues ?? [day], at('18:00', 1));
    const all = [looped(passes, clears), ...plates];
    return playForward({ ...base, plates: new Map(all.map((one) => [one.id, one])), ...more });
  };
  const passesOf = (result: ReturnType<typeof playForward>) =>
    result.starts.map((start) => [start.printAt, start.loop?.pass ?? null]);

  it('prints pass after pass with no heating and no visit until the row has enough', () => {
    const result = played({});
    expect(result.starts).toHaveLength(10);
    expect(new Set(result.starts.map((start) => start.loop?.id)).size).toBe(1);
    expect(passesOf(result).slice(0, 3)).toEqual([
      [at('08:10'), 1],
      [at('09:10'), 2],
      [at('10:10'), 3],
    ]);
    expect(result.queueEnds.get('Day')?.at).toEqual(at('18:10'));
    expect(result.visits).toEqual([]);
  });

  it('waits for a person after the last pass when the code leaves the plate on the bed', () => {
    const result = played({ clears: false, left: 12 });
    expect(passesOf(result).map(([, pass]) => pass)).toEqual([1, 2, 3]);
    expect(result.visits).toHaveLength(1);
    expect(result.starts.map((start) => start.clearedAt)).toEqual([
      at('09:10'),
      at('10:10'),
      at('11:30'),
    ]);
  });

  it('starts the file again, with heating, once its passes are printed', () => {
    const result = played({ passes: 2, left: 12 });
    expect(passesOf(result)).toEqual([
      [at('08:10'), 1],
      [at('09:10'), 2],
      [at('10:20'), 1],
    ]);
    expect(new Set(result.starts.map((start) => start.loop?.id)).size).toBe(2);
    const cleared = played({ passes: 2, left: 12, clears: false });
    expect(cleared.starts[2]?.printAt).toEqual(at('10:40'));
  });

  it('stops before a print block', () => {
    const fits = (_from: Date, to: Date) => to <= at('11:30') || _from >= at('12:00');
    const printers = [printer('Whiskers', { queueIds: ['Day'], startS: 600, fits })];
    const { starts } = played({ left: 16, printers });
    expect(starts.map((start) => start.loop?.pass)).toEqual([1, 2, 3, 1]);
    expect(starts[3]?.printAt.getTime()).toBeGreaterThanOrEqual(at('12:00').getTime());
  });

  it('shares its row with another printer', () => {
    const { starts } = played({
      left: 24,
      printers: ['Whiskers', 'Mittens'].map((name) => printer(name, { queueIds: ['Day'] })),
    });
    expect(starts).toHaveLength(6);
    expect(starts.filter((start) => start.printerId === 'mittens')).toHaveLength(3);
  });

  it('ends for a plate from a higher queue, which starts at once only on a cleared bed', () => {
    const higher = queue('Night', [
      row('Night', ['Feather clips'], 0, {
        targets: { [CLIP]: 24 },
        progress: { [CLIP]: { target: 24, made: 0, printing: 0, left: 24 } },
      }),
    ]);
    const options = {
      left: 16,
      printers: [printer('Whiskers', { queueIds: ['Night', 'Day'], startS: 600, coolingS: 1200 })],
      queues: [queue('Day', [row('Day', ['Four handles'], 16)]), higher],
      paused: {
        queues: new Map([['Night', at('09:30')]]),
        rows: new Map(),
        parts: new Map(),
        products: new Map(),
      },
    };
    const names = (result: ReturnType<typeof playForward>) =>
      result.starts.map((start) => [start.plateId, start.printAt]);
    expect(names(played(options)).slice(0, 4)).toEqual([
      ['Four handles', at('08:10')],
      ['Four handles', at('09:10')],
      ['Feather clips', at('10:20')],
      ['Four handles', at('11:50')],
    ]);
    expect(names(played({ ...options, clears: false }))[2]).toEqual(['Feather clips', at('10:40')]);
  });

  describe('plays like ordinary prints on a printer cleared the moment each one ends', () => {
    const cat = (name: string, change: Parameters<typeof printer>[1] = {}) =>
      printer(name, { queueIds: ['Day'], startS: 0, coolingS: 0, ...change });
    const clips = () =>
      queue('Night', [
        row('Night', ['Feather clips'], 0, {
          targets: { [CLIP]: 24 },
          progress: { [CLIP]: { target: 24, made: 0, printing: 0, left: 24 } },
        }),
      ]);
    const day = (left = 16) => queue('Day', [row('Day', ['Four handles'], left)]);
    const paused = (queueId: string) => ({
      queues: new Map([[queueId, at('10:30')]]),
      rows: new Map(),
      parts: new Map(),
      products: new Map(),
    });
    const scenarios: [string, () => Parameters<typeof played>[0]][] = [
      ['a target', () => ({ queues: [day(10)], printers: [cat('Whiskers')] })],
      [
        'a print block',
        () => ({
          queues: [day(16)],
          printers: [
            cat('Whiskers', { fits: (from, to) => to <= at('10:30') || from >= at('12:00') }),
          ],
        }),
      ],
      [
        'two printers on one row',
        () => ({ queues: [day(24)], printers: [cat('Whiskers'), cat('Mittens')] }),
      ],
      [
        'a queue paused until later',
        () => ({ printers: [cat('Whiskers')], queues: [day()], paused: paused('Day') }),
      ],
      [
        'a plate from a higher queue',
        () => ({
          printers: [cat('Whiskers', { queueIds: ['Night', 'Day'] })],
          queues: [day(), clips()],
          paused: paused('Night'),
        }),
      ],
    ];
    it.each(scenarios)('with %s', (_, options) => {
      const farm = options();
      const starts = (passes: number | null) =>
        played({ ...farm, passes }).starts.map((start) => [
          start.printerId,
          start.plateId,
          start.rowId,
          start.printAt,
          start.endsAt,
        ]);
      // A file of one pass that clears its plate is an ordinary print with nobody needed after it.
      const ordinary = starts(1);
      expect(ordinary.length).toBeGreaterThan(2);
      expect(starts(null)).toEqual(ordinary);
    });
  });

  it('goes on with a loop under way from the pass it is in', () => {
    const result = played({
      left: 8,
      loops: new Map([
        [
          'whiskers',
          {
            id: 'loop-1',
            plateId: 'Four handles',
            versionId: 'Four handles-v1',
            pass: 3,
            passesLeft: null,
          },
        ],
      ]),
      busyUntil: new Map([['whiskers', at('08:20')]]),
    });
    expect(result.starts.map((start) => [start.printAt, start.loop])).toEqual([
      [at('08:20'), { id: 'loop-1', pass: 4 }],
      [at('09:20'), { id: 'loop-1', pass: 5 }],
    ]);
  });

  describe('prints what an ordinary plate prints that is cleared the moment it ends', () => {
    type Farm = Pick<ForecastInput, 'orders' | 'paused'> & {
      queues: ReturnType<typeof queue>[];
      fits: (from: Date, to: Date) => boolean;
      printers: string[];
    };
    const none = new Map<string, Date | null>();
    const handles = (left: number, change = {}) => row('Day', ['Four handles'], left, change);
    const clips = (left: number) =>
      row('Night', ['Feather clips'], left, {
        targets: { [CLIP]: left },
        progress: { [CLIP]: { target: left, made: 0, printing: 0, left } },
      });
    const pausedUntil = (queueId: string, until: Date | null) => ({
      paused: { queues: new Map([[queueId, until]]), rows: none, parts: none, products: none },
    });
    const day = (change: Parameters<typeof queue>[2] = {}) => ({
      queues: [queue('Day', [handles(40)], change)],
    });
    const cases: Array<[string, Partial<Farm>]> = [
      ['a target', { queues: [queue('Day', [handles(18)])] }],
      ['two rows', { queues: [queue('Day', [handles(8), handles(12)])] }],
      ['ends while people are here', day({ ends: 'here' })],
      ['ends while nobody is here', day({ ends: 'away' })],
      ['a day of the week', day({ days: [2] })],
      ['a window', day({ from: at('10:00'), to: at('15:00') })],
      ['a print block', { fits: (from, to) => to <= at('11:00') || from >= at('13:30') }],
      ['two printers on one row', { printers: ['Whiskers', 'Mittens'] }],
      ['a paused queue', pausedUntil('Day', at('12:15'))],
      [
        'a plate from a higher queue',
        {
          queues: [queue('Night', [clips(48)]), queue('Day', [handles(20)])],
          ...pausedUntil('Night', at('10:30')),
        },
      ],
      [
        'a cancelled order',
        {
          queues: [queue('Day', [orderRow('Day', ['Four handles'], 'wands', 20), handles(8)])],
          orders: new Map([['wands', 'cancelled']]),
        },
      ],
    ];
    const prints = (one: ReturnType<typeof plate>, farm: Partial<Farm>) => {
      const { printers = ['Whiskers'], fits = () => true, queues = [], ...more } = farm;
      const queueIds = ['Night', 'Day'];
      const base = forecast(
        at('08:00'),
        printers.map((name) => printer(name, { queueIds, fits })),
        queues,
        at('18:00', 1),
      );
      const all = [one, ...plates.map((other) => ({ ...other, clearsItself: true }))];
      const result = playForward({
        ...base,
        plates: new Map(all.map((each) => [each.id, each])),
        visits: () => null,
        ...more,
      });
      return result.starts.map(({ loop: _, ...start }) => start);
    };

    it.each(cases)('with %s', (_, change) => {
      const farm = { ...day(), ...change };
      const ordinary = plate('Four handles', 1, { [HANDLE]: 4 }, { clearsItself: true });
      const starts = prints(ordinary, farm);
      expect(starts.length).toBeGreaterThan(1);
      expect(prints(looped(null), farm)).toEqual(starts);
      expect(prints(looped(3), farm)).toEqual(starts);
    });
  });
});
