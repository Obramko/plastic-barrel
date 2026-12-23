import { describe, expect, it } from 'vitest';
import {
  type DatedForecastOrder,
  datedForecast,
  type ForecastPlace,
  type PlayedRows,
} from './order-forecast.ts';

const at = (day: number, time = '12:00') =>
  new Date(`2026-12-${String(day).padStart(2, '0')}T${time}:00Z`);
/** The four weeks the farm plays forward. */
const SPAN = { from: at(1, '00:00'), until: at(29, '08:00') };

/** Twenty cat wands, due on 3 December: twenty handles and forty clips, none made yet. */
const wands = (change: Partial<DatedForecastOrder> = {}): DatedForecastOrder => {
  const needs = change.needs ?? [
    { partId: 'handle', left: 20, made: 0 },
    { partId: 'clip', left: 40, made: 0 },
  ];
  const deadline = change.deadline === undefined ? at(3, '23:59') : change.deadline;
  const parts = Object.fromEntries(
    needs.map(({ partId, left }) => [partId, { needed: partId === 'clip' ? 40 : 20, left }]),
  );
  const dates = [{ deadline, covered: false, parts }];
  return { id: 'wands', deadline, state: 'active', needs, dates, ...change };
};

const places: ForecastPlace[] = [
  { rowId: 'handles', partIds: ['handle'] },
  { rowId: 'clips', partIds: ['clip'] },
];

const planned = (partId: string, count: number, endsAt: Date, change = {}) => ({
  locationId: '',
  rowId: `${partId}s`,
  partId,
  count,
  endsAt,
  ...change,
});

/**
 * The forecast whose rows end with the last of these plates; `never` names the rows that do not, and
 * `spent` those that reached their caps.
 */
function plays(
  plates: PlayedRows['planned'],
  {
    never = [],
    spent = [],
    printing = [],
  }: { never?: string[]; spent?: string[]; printing?: [string, Date | null][] } = {},
): PlayedRows {
  const ends = new Map<string, Date | null>();
  for (const { rowId, endsAt } of plates) {
    const known = ends.get(rowId);
    if (known == null || endsAt > known) ends.set(rowId, endsAt);
  }
  for (const rowId of never) ends.set(rowId, null);
  const makes = new Map([...ends.keys()].map((rowId) => [rowId, new Set(['handle', 'clip'])]));
  for (const rowId of spent) makes.set(rowId, new Set());
  return { ends, makes, planned: plates, printing: new Map(printing) };
}

describe('an order against its deadline in the forecast', () => {
  it('ends with its last part; before the deadline it is on time', () => {
    const played = plays([planned('handle', 20, at(2)), planned('clip', 40, at(3, '18:00'))]);
    expect(datedForecast(wands(), places, played, SPAN)).toEqual({
      orderId: 'wands',
      at: at(3, '18:00'),
      noEnd: null,
      late: false,
      dates: [{ deadline: at(3, '23:59'), at: at(3, '18:00'), noEnd: null, late: false }],
    });
  });

  it('a part that ends after the deadline makes it late', () => {
    const played = plays([planned('handle', 20, at(2)), planned('clip', 40, at(5))]);
    expect(datedForecast(wands(), places, played, SPAN)).toMatchObject({
      at: at(5),
      late: true,
    });
  });

  it('a row not done within the forecast: late when the deadline lies inside it', () => {
    const played = plays([planned('handle', 20, at(2))], { never: ['clips'] });
    expect(datedForecast(wands(), places, played, SPAN)).toMatchObject({
      at: null,
      noEnd: 'horizon',
      late: true,
    });
    const far = wands({ deadline: at(31) });
    expect(datedForecast(far, places, played, SPAN)).toMatchObject({
      at: null,
      noEnd: 'horizon',
      late: false,
    });
  });

  it('a deadline already passed with parts still to print is late', () => {
    const passed = wands({ deadline: at(1, '00:00') });
    const played = plays([
      planned('handle', 20, at(1, '10:00')),
      planned('clip', 40, at(1, '12:00')),
    ]);
    expect(datedForecast(passed, places, played, SPAN)?.late).toBe(true);
  });

  it('says nothing without a deadline, or for an order that is not active', () => {
    const played = plays([planned('handle', 20, at(2)), planned('clip', 40, at(5))]);
    expect(datedForecast(wands({ deadline: null }), places, played, SPAN)).toBeNull();
    expect(datedForecast(wands({ state: 'paused' }), places, played, SPAN)).toBeNull();
  });

  it('says nothing when nothing prints and no row has plates left to start', () => {
    expect(datedForecast(wands(), places, plays([]), SPAN)).toBeNull();
  });

  it('waits for the prints that run now, also when they end last', () => {
    const played = plays([planned('handle', 20, at(2)), planned('clip', 20, at(2))], {
      printing: [['clip', at(4)]],
    });
    const needs = [
      { partId: 'handle', left: 20, made: 0 },
      { partId: 'clip', left: 20, made: 0 },
    ];
    expect(datedForecast(wands({ needs }), places, played, SPAN)).toMatchObject({
      at: at(4),
      late: true,
    });
  });

  it('ends with the prints that run now when nothing is left to start', () => {
    const needs = [
      { partId: 'handle', left: 0, made: 20 },
      { partId: 'clip', left: 0, made: 0 },
    ];
    const played = plays([], { printing: [['clip', at(2)]] });
    expect(datedForecast(wands({ needs }), places, played, SPAN)).toMatchObject({
      at: at(2),
      late: false,
    });
  });
});

describe.each([
  ['one date', []],
  ['several dates', [{ deadline: at(1), covered: true, parts: {} }]],
])('what is known of an order with %s gives its earliest end', (_, earlier) => {
  const order = (change: Partial<DatedForecastOrder> = {}) => {
    const one = wands(change);
    return { ...one, dates: [...earlier, ...one.dates] };
  };
  const forecast = (played: PlayedRows, rows = places, change = {}) =>
    datedForecast(order(change), rows, played, SPAN);
  const capped = [
    { rowId: 'handles', partIds: ['handle'], caps: { handle: 10 } },
    { rowId: 'clips', partIds: ['clip'], caps: { clip: null } },
  ];

  it('is late when the caps of its rows stop short of the need, and says so', () => {
    const played = plays([planned('handle', 10, at(2)), planned('clip', 40, at(2))]);
    const late = { at: null, noEnd: 'caps', late: true };
    expect(forecast(played, capped)).toMatchObject({ ...late, dates: [late] });
  });

  it('a capped row not done within the forecast is not short of the need', () => {
    const played = plays([planned('clip', 40, at(2))], { never: ['handles'] });
    expect(forecast(played, capped)).toMatchObject({ at: null, noEnd: 'horizon', late: true });
  });

  it('is late past the deadline with a print of no known end', () => {
    const needs = [
      { partId: 'handle', left: 20, made: 0 },
      { partId: 'clip', left: 20, made: 0 },
    ];
    const printing: [string, null][] = [['clip', null]];
    const late = { at: null, noEnd: 'unknown', late: true };
    const handles = plays([planned('handle', 20, at(5)), planned('clip', 20, at(2))], { printing });
    expect(forecast(handles, places, { needs })).toMatchObject({ ...late, dates: [late] });
    // The clips left to start are known too, though the paused print of clips is not.
    const clips = plays([planned('handle', 20, at(2)), planned('clip', 20, at(5))], { printing });
    expect(forecast(clips, places, { needs })).toMatchObject(late);
    const inTime = plays([planned('handle', 20, at(2)), planned('clip', 20, at(2))], { printing });
    expect(forecast(inTime, places, { needs })).toBeNull();
  });

  it('stays late because of the cap while the last plate up to it prints, and after it', () => {
    const late = { at: null, noEnd: 'caps', late: true };
    const clip = { partId: 'clip', left: 40, made: 0 };
    const clips = [planned('clip', 40, at(2))];
    const printing: [string, Date][] = [['handle', at(1, '10:00')]];
    const last = plays(clips, { spent: ['handles'], printing });
    const needs = [{ partId: 'handle', left: 10, made: 0 }, clip];
    expect(forecast(last, capped, { needs })).toMatchObject({ ...late, dates: [late] });
    const done = plays(clips, { spent: ['handles'] });
    const made = [{ partId: 'handle', left: 10, made: 10 }, clip];
    expect(forecast(done, capped, { needs: made })).toMatchObject({ ...late, dates: [late] });
  });

  it('is not short because of a cap when another row makes the part without one', () => {
    const rows = [...capped, { rowId: 'more', partIds: ['handle'], caps: { handle: null } }];
    const needs = [
      { partId: 'handle', left: 10, made: 10 },
      { partId: 'clip', left: 40, made: 0 },
    ];
    const clips = planned('clip', 40, at(2));
    const more = planned('handle', 10, at(3), { rowId: 'more' });
    expect(forecast(plays([clips, more], { spent: ['handles'] }), rows, { needs })).toMatchObject({
      at: at(3),
      late: false,
    });
    // No forecast plays that row, such as in a location without printers.
    expect(forecast(plays([clips], { spent: ['handles'] }), rows, { needs })).toBeNull();
  });

  it('is late past the deadline with a part that is in no queue, or whose row nothing plays', () => {
    const late = { at: null, noEnd: 'unknown', late: true };
    for (const rows of [places, places.slice(1)]) {
      expect(forecast(plays([planned('clip', 40, at(5))]), rows)).toMatchObject(late);
      expect(forecast(plays([planned('clip', 40, at(2))]), rows)).toBeNull();
    }
  });

  it('is late once the deadline passed, since nothing missing is made before now', () => {
    const passed = { deadline: new Date('2026-11-30T12:00:00Z') };
    const late = { at: null, noEnd: 'unknown', late: true };
    expect(forecast(plays([]), [], passed)).toMatchObject({ ...late, dates: [late] });
    expect(forecast(plays([]), [], { deadline: at(2) })).toBeNull();
  });
});

describe('an order with rows in two locations (shared order counter spec 9.3)', () => {
  /** Twenty handles due on 3 December, from Day in the Cat Room and Night in the Kitten Loft. */
  const handles = wands({ needs: [{ partId: 'handle', left: 20, made: 0 }] });
  const rooms = (nightCap: number | null): ForecastPlace[] => [
    { rowId: 'day', partIds: ['handle'], locationId: 'cat-room', caps: { handle: null } },
    { rowId: 'night', partIds: ['handle'], locationId: 'kitten-loft', caps: { handle: nightCap } },
  ];
  const day = { rowId: 'day', locationId: 'cat-room' };
  const night = { rowId: 'night', locationId: 'kitten-loft' };

  it('ends at the earliest location that makes all it needs alone', () => {
    const played = plays([planned('handle', 20, at(5), day), planned('handle', 20, at(2), night)]);
    expect(datedForecast(handles, rooms(null), played, SPAN)).toMatchObject({
      at: at(2),
      late: false,
    });
  });

  it('a location with only a capped row cannot end the order alone', () => {
    const played = plays([planned('handle', 20, at(5), day), planned('handle', 10, at(2), night)]);
    expect(datedForecast(handles, rooms(10), played, SPAN)).toMatchObject({
      at: at(5),
      late: true,
    });
  });

  it('a location whose row is not done within the forecast leaves the other to end it', () => {
    const played = plays([planned('handle', 20, at(3, '18:00'), night)], { never: ['day'] });
    expect(datedForecast(handles, rooms(null), played, SPAN)).toMatchObject({
      at: at(3, '18:00'),
      late: false,
    });
  });
});

describe('an order with several dates in the forecast', () => {
  /** 1000 wands, 100 of them by 3 December: 200 handles and 40 clips made, 24 clips printing. */
  const dated = (change: Partial<DatedForecastOrder> = {}): DatedForecastOrder => ({
    ...wands({ deadline: at(20) }),
    needs: [
      { partId: 'clip', left: 936, made: 40 },
      { partId: 'handle', left: 0, made: 200 },
    ],
    dates: [
      {
        deadline: at(3),
        covered: false,
        parts: { clip: { needed: 100, left: 36 }, handle: { needed: 100, left: 0 } },
      },
      {
        deadline: at(20),
        covered: false,
        parts: { clip: { needed: 1000, left: 936 }, handle: { needed: 200, left: 0 } },
      },
    ],
    ...change,
  });
  const clips = [{ rowId: 'clips', partIds: ['clip'], locationId: 'cat-room' }];
  const plate = (endsAt: Date, change = {}) => ({
    locationId: 'cat-room',
    rowId: 'clips',
    partId: 'clip',
    count: 24,
    endsAt,
    ...change,
  });
  const played = (change: Partial<PlayedRows> = {}): PlayedRows => {
    const ends = change.ends ?? new Map([['clips', at(15)]]);
    return {
      planned: [plate(at(2, '14:00')), plate(at(2, '10:00')), plate(at(15), { count: 900 })],
      printing: new Map([['clip', at(1, '06:00')]]),
      ...change,
      ends,
      makes: new Map([...ends.keys()].map((rowId) => [rowId, new Set(['clip'])])),
    };
  };

  it('a date ends with the plate that brings its last missing part', () => {
    expect(datedForecast(dated(), clips, played(), SPAN)).toEqual({
      orderId: 'wands',
      at: at(15),
      noEnd: null,
      late: false,
      dates: [
        { deadline: at(3), at: at(2, '14:00'), noEnd: null, late: false },
        { deadline: at(20), at: at(15), noEnd: null, late: false },
      ],
    });
  });

  it('is late when an earlier date is, though all of it ends in time', () => {
    const planned = [plate(at(2)), plate(at(4)), plate(at(15), { count: 900 })];
    const result = datedForecast(dated(), clips, played({ planned }), SPAN);
    expect(result?.late).toBe(true);
    expect(result?.dates.map((date) => date.late)).toEqual([true, false]);
  });

  it('a date takes the earliest location that can make its parts alone', () => {
    const rooms = [...clips, { rowId: 'loft', partIds: ['clip'], locationId: 'kitten-loft' }];
    const loft = { locationId: 'kitten-loft', rowId: 'loft' };
    const planned = [
      plate(at(1)),
      plate(at(2)),
      plate(at(1, '08:00'), loft),
      plate(at(1, '18:00'), loft),
    ];
    const ends = new Map([
      ['clips', at(15)],
      ['loft', at(14)],
    ]);
    const result = datedForecast(dated(), rooms, played({ planned, ends }), SPAN);
    expect(result?.dates[0]?.at).toEqual(at(1, '18:00'));
  });

  it('with capped rows only, a date takes the plates of all of them together', () => {
    const rooms = [
      { rowId: 'clips', partIds: ['clip'], locationId: 'cat-room', caps: { clip: 24 } },
      { rowId: 'loft', partIds: ['clip'], locationId: 'kitten-loft', caps: { clip: 24 } },
    ];
    const planned = [plate(at(1)), plate(at(2), { locationId: 'kitten-loft', rowId: 'loft' })];
    const ends = new Map([
      ['clips', at(1)],
      ['loft', at(2)],
    ]);
    const result = datedForecast(dated(), rooms, played({ planned, ends }), SPAN);
    expect(result?.dates).toEqual([
      { deadline: at(3), at: at(2), noEnd: null, late: false },
      // The caps stop long before the 936 clips the last date lacks.
      { deadline: at(20), at: null, noEnd: 'caps', late: true },
    ]);
    expect(result).toMatchObject({ at: null, late: true });
  });

  it('caps that end below what a date lacks do not bring it', () => {
    const capped = clips.map((place) => ({ ...place, caps: { clip: 24 } }));
    const planned = [plate(at(2))];
    const ends = new Map([['clips', at(2)]]);
    const result = datedForecast(dated(), capped, played({ planned, ends }), SPAN);
    expect(result?.dates[0]).toEqual({ deadline: at(3), at: null, noEnd: 'caps', late: true });
  });

  it('the last date waits for the running prints too, and never ends before an earlier one', () => {
    const order = dated({
      needs: [
        { partId: 'clip', left: 20, made: 0 },
        { partId: 'handle', left: 0, made: 0 },
      ],
      dates: [
        {
          deadline: at(18),
          covered: false,
          parts: { clip: { needed: 10, left: 10 }, handle: { needed: 10, left: 0 } },
        },
        {
          deadline: at(19),
          covered: false,
          parts: { clip: { needed: 20, left: 20 }, handle: { needed: 20, left: 0 } },
        },
      ],
    });
    const printing = new Map([['handle', at(20)]]);
    const planned = [plate(at(17))];
    const ends = new Map([['clips', at(17)]]);
    expect(datedForecast(order, clips, played({ printing, planned, ends }), SPAN)).toEqual({
      orderId: 'wands',
      at: at(20),
      noEnd: null,
      late: true,
      dates: [
        { deadline: at(18), at: at(20), noEnd: null, late: true },
        { deadline: at(19), at: at(20), noEnd: null, late: true },
      ],
    });
  });

  it('the last date ends with the prints when nothing is left to start', () => {
    const order = dated({
      needs: [{ partId: 'clip', left: 0, made: 0 }],
      dates: [
        { deadline: at(3), covered: false, parts: { clip: { needed: 10, left: 0 } } },
        { deadline: at(4), covered: false, parts: { clip: { needed: 20, left: 0 } } },
      ],
    });
    const nothing = {
      printing: new Map([['clip', at(5)]]),
      planned: [],
      ends: new Map(),
      makes: new Map(),
    };
    const result = datedForecast(order, clips, nothing, SPAN);
    expect(result).toMatchObject({ at: at(5), late: true });
    expect(result?.dates.map((date) => date.at)).toEqual([at(5), at(5)]);
  });

  it('says nothing of an order whose product has no parts', () => {
    const bare = dated({
      needs: [],
      dates: [
        { deadline: at(3), covered: false, parts: {} },
        { deadline: at(20), covered: false, parts: {} },
      ],
    });
    expect(datedForecast(bare, [], played({ planned: [], ends: new Map() }), SPAN)).toBeNull();
  });

  it('a date whose missing parts all print ends with the last of those prints', () => {
    const [, last] = dated().dates;
    const first = { deadline: at(3), covered: false, parts: { clip: { needed: 64, left: 0 } } };
    const order = dated({ dates: last === undefined ? [first] : [first, last] });
    const printing = new Map([['clip', at(1, '16:00')]]);
    expect(datedForecast(order, clips, played({ printing }), SPAN)?.dates[0]).toEqual({
      deadline: at(3),
      at: at(1, '16:00'),
      noEnd: null,
      late: false,
    });
  });

  it('says nothing of a date that waits for a print with no end known', () => {
    const printing = new Map([['clip', null]]);
    const result = datedForecast(dated(), clips, played({ printing }), SPAN);
    expect(result).toBeNull();
  });

  it('does not wait for prints of a part the date has', () => {
    const printing = new Map([
      ['clip', at(1, '06:00')],
      ['handle', at(9)],
    ]);
    const result = datedForecast(dated(), clips, played({ printing }), SPAN);
    expect(result?.dates[0]?.at).toEqual(at(2, '14:00'));
  });

  it('a date not reached within the forecast is late when it falls inside it', () => {
    const planned = [plate(at(2))];
    const ends = new Map([['clips', null]]);
    const result = datedForecast(dated(), clips, played({ planned, ends }), SPAN);
    expect(result?.dates[0]).toEqual({ deadline: at(3), at: null, noEnd: 'horizon', late: true });
  });

  it('says nothing of a date that is covered, or lacks a part no row makes', () => {
    const [first, last] = dated().dates;
    if (first === undefined || last === undefined) throw new Error('two dates');
    const covered = dated({ dates: [{ ...first, covered: true }, last] });
    expect(datedForecast(covered, clips, played(), SPAN)?.dates).toHaveLength(1);
    const handles = { ...first, parts: { handle: { needed: 205, left: 5 } } };
    const missing = dated({ dates: [handles, last] });
    expect(datedForecast(missing, clips, played(), SPAN)?.dates).toHaveLength(1);
  });

  it('forecasts the dates before an open rest', () => {
    const [first, last] = dated().dates;
    if (first === undefined || last === undefined) throw new Error('two dates');
    const open = dated({ deadline: null, dates: [first, { ...last, deadline: null }] });
    expect(datedForecast(open, clips, played(), SPAN)).toEqual({
      orderId: 'wands',
      at: at(15),
      noEnd: null,
      late: false,
      dates: [
        { deadline: at(3), at: at(2, '14:00'), noEnd: null, late: false },
        { deadline: null, at: at(15), noEnd: null, late: false },
      ],
    });
  });
});
