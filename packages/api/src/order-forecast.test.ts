import { describe, expect, it } from 'vitest';
import { type ForecastOrder, orderForecast } from './order-forecast.ts';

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
