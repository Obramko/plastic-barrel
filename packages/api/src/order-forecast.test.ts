import { describe, expect, it } from 'vitest';
import {
  type DatedForecastOrder,
  datedForecast,
  type ForecastOrder,
  orderForecast,
  type PlayedRows,
} from './order-forecast.ts';

const at = (day: number, time = '12:00') =>
  new Date(`2026-12-${String(day).padStart(2, '0')}T${time}:00Z`);
const HORIZON = at(29, '08:00');

/** Twenty cat wand handles, due on 3 December, in two rows. */
const wands = (change: Partial<ForecastOrder> = {}): ForecastOrder => ({
  id: 'wands',
  deadline: at(3, '23:59'),
  state: 'active',
  needs: [
    { partId: 'handle', left: 20 },
    { partId: 'clip', left: 40 },
  ],
  ...change,
});

const places = [
  { rowId: 'handles', partIds: ['handle'] },
  { rowId: 'clips', partIds: ['clip'] },
];

describe('an order against its deadline in the forecast', () => {
  it('ends with its last row; before the deadline it is on time', () => {
    const ends = new Map([
      ['handles', at(2)],
      ['clips', at(3, '18:00')],
    ]);
    expect(orderForecast(wands(), places, ends, HORIZON)).toEqual({
      orderId: 'wands',
      at: at(3, '18:00'),
      late: false,
    });
  });

  it('a row that ends after the deadline makes it late', () => {
    const ends = new Map([
      ['handles', at(2)],
      ['clips', at(5)],
    ]);
    expect(orderForecast(wands(), places, ends, HORIZON)).toEqual({
      orderId: 'wands',
      at: at(5),
      late: true,
    });
  });

  it('a row not done within the forecast: late when the deadline lies inside it', () => {
    const ends = new Map<string, Date | null>([
      ['handles', at(2)],
      ['clips', null],
    ]);
    expect(orderForecast(wands(), places, ends, HORIZON)).toEqual({
      orderId: 'wands',
      at: null,
      late: true,
    });
    const far = wands({ deadline: at(31) });
    expect(orderForecast(far, places, ends, HORIZON)).toEqual({
      orderId: 'wands',
      at: null,
      late: false,
    });
  });

  it('a deadline already passed with parts still to print is late', () => {
    const passed = wands({ deadline: at(1, '00:00') });
    const ends = new Map([
      ['handles', at(1, '10:00')],
      ['clips', at(1, '12:00')],
    ]);
    expect(orderForecast(passed, places, ends, HORIZON)?.late).toBe(true);
  });

  it('says nothing without a deadline, for an order that is not active, or with a part in no queue', () => {
    const ends = new Map([
      ['handles', at(2)],
      ['clips', at(5)],
    ]);
    expect(orderForecast(wands({ deadline: null }), places, ends, HORIZON)).toBeNull();
    expect(orderForecast(wands({ state: 'paused' }), places, ends, HORIZON)).toBeNull();
    const handlesOnly = [{ rowId: 'handles', partIds: ['handle'] }];
    expect(orderForecast(wands(), handlesOnly, ends, HORIZON)).toBeNull();
  });

  it('says nothing when no row has plates left to start: what prints now ends the order', () => {
    expect(orderForecast(wands(), places, new Map(), HORIZON)).toBeNull();
  });
});

describe('an order with rows in two locations (shared order counter spec 9.3)', () => {
  /** Thirty handles due on 3 December, from Day in the Cat Room and Night in the Kitten Loft. */
  const handles = wands({ needs: [{ partId: 'handle', left: 30 }] });

  it('ends at the earliest location that makes all it needs alone', () => {
    const twoRooms = [
      { rowId: 'day', partIds: ['handle'], locationId: 'cat-room', caps: { handle: null } },
      { rowId: 'night', partIds: ['handle'], locationId: 'kitten-loft', caps: { handle: null } },
    ];
    const ends = new Map([
      ['day', at(5)],
      ['night', at(2)],
    ]);
    expect(orderForecast(handles, twoRooms, ends, HORIZON)).toEqual({
      orderId: 'wands',
      at: at(2),
      late: false,
    });
  });

  it('a location with only a capped row cannot end the order alone', () => {
    const twoRooms = [
      { rowId: 'day', partIds: ['handle'], locationId: 'cat-room', caps: { handle: null } },
      { rowId: 'night', partIds: ['handle'], locationId: 'kitten-loft', caps: { handle: 10 } },
    ];
    const ends = new Map([
      ['day', at(5)],
      ['night', at(2)],
    ]);
    expect(orderForecast(handles, twoRooms, ends, HORIZON)).toEqual({
      orderId: 'wands',
      at: at(5),
      late: true,
    });
  });

  it('a location whose row is not done within the forecast leaves the other to end it', () => {
    const twoRooms = [
      { rowId: 'day', partIds: ['handle'], locationId: 'cat-room', caps: { handle: null } },
      { rowId: 'night', partIds: ['handle'], locationId: 'kitten-loft', caps: { handle: null } },
    ];
    const ends = new Map<string, Date | null>([
      ['day', null],
      ['night', at(3, '18:00')],
    ]);
    expect(orderForecast(handles, twoRooms, ends, HORIZON)).toEqual({
      orderId: 'wands',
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
  const played = (change: Partial<PlayedRows> = {}): PlayedRows => ({
    ends: new Map([['clips', at(15)]]),
    planned: [plate(at(2, '14:00')), plate(at(2, '10:00')), plate(at(15))],
    printing: new Map([['clip', at(1, '06:00')]]),
    ...change,
  });

  it('a date ends with the plate that brings its last missing part', () => {
    expect(datedForecast(dated(), clips, played(), HORIZON)).toEqual({
      orderId: 'wands',
      at: at(15),
      late: false,
      dates: [
        { deadline: at(3), at: at(2, '14:00'), late: false },
        { deadline: at(20), at: at(15), late: false },
      ],
    });
  });

  it('is late when an earlier date is, though all of it ends in time', () => {
    const planned = [plate(at(2)), plate(at(4)), plate(at(15))];
    const result = datedForecast(dated(), clips, played({ planned }), HORIZON);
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
    const result = datedForecast(dated(), rooms, played({ planned, ends }), HORIZON);
    expect(result?.dates[0]?.at).toEqual(at(1, '18:00'));
  });

  it('with capped rows only, a date ends with the last of them', () => {
    const capped = clips.map((place) => ({ ...place, caps: { clip: 100 } }));
    expect(datedForecast(dated(), capped, played(), HORIZON)?.dates[0]?.at).toEqual(at(15));
  });

  it('a date whose missing parts all print ends with the last of those prints', () => {
    const [, last] = dated().dates;
    const first = { deadline: at(3), covered: false, parts: { clip: { needed: 64, left: 0 } } };
    const order = dated({ dates: last === undefined ? [first] : [first, last] });
    const printing = new Map([['clip', at(1, '16:00')]]);
    expect(datedForecast(order, clips, played({ printing }), HORIZON)?.dates[0]).toEqual({
      deadline: at(3),
      at: at(1, '16:00'),
      late: false,
    });
  });

  it('says nothing of a date that waits for a print with no end known', () => {
    const printing = new Map([['clip', null]]);
    const result = datedForecast(dated(), clips, played({ printing }), HORIZON);
    expect(result?.dates.map((date) => date.deadline)).toEqual([at(20)]);
  });

  it('does not wait for prints of a part the date has', () => {
    const printing = new Map([
      ['clip', at(1, '06:00')],
      ['handle', at(9)],
    ]);
    const result = datedForecast(dated(), clips, played({ printing }), HORIZON);
    expect(result?.dates[0]?.at).toEqual(at(2, '14:00'));
  });

  it('a date not reached within the forecast is late when it falls inside it', () => {
    const planned = [plate(at(2))];
    const ends = new Map([['clips', null]]);
    const result = datedForecast(dated(), clips, played({ planned, ends }), HORIZON);
    expect(result?.dates[0]).toEqual({ deadline: at(3), at: null, late: true });
  });

  it('says nothing of a date that is covered, or lacks a part no row makes', () => {
    const [first, last] = dated().dates;
    if (first === undefined || last === undefined) throw new Error('two dates');
    const covered = dated({ dates: [{ ...first, covered: true }, last] });
    expect(datedForecast(covered, clips, played(), HORIZON)?.dates).toHaveLength(1);
    const handles = { ...first, parts: { handle: { needed: 205, left: 5 } } };
    const missing = dated({ dates: [handles, last] });
    expect(datedForecast(missing, clips, played(), HORIZON)?.dates).toHaveLength(1);
  });

  it('forecasts the dates before an open rest', () => {
    const [first, last] = dated().dates;
    if (first === undefined || last === undefined) throw new Error('two dates');
    const open = dated({ deadline: null, dates: [first, { ...last, deadline: null }] });
    expect(datedForecast(open, clips, played(), HORIZON)).toEqual({
      orderId: 'wands',
      at: at(15),
      late: false,
      dates: [
        { deadline: at(3), at: at(2, '14:00'), late: false },
        { deadline: null, at: at(15), late: false },
      ],
    });
  });

  it('is the forecast of the order when it has one date', () => {
    const [, last] = dated().dates;
    if (last === undefined) throw new Error('two dates');
    const one = dated({ dates: [last] });
    expect(datedForecast(one, clips, played(), HORIZON)).toEqual({
      ...orderForecast(one, clips, played().ends, HORIZON),
      dates: [{ deadline: at(20), at: at(15), late: false }],
    });
    expect(
      datedForecast(
        dated({ deadline: null, dates: [{ ...last, deadline: null }] }),
        clips,
        played(),
        HORIZON,
      ),
    ).toBeNull();
  });
});
