import type { DaySnapshot, VisitForecast } from '@plastic-barrel/channel-kit';
import { describe, expect, it } from 'vitest';
import { type HeadMessage, headMessage, shownTimes } from './head.ts';

const TOWER = 'a0000000-0000-4000-8000-000000000001';
const ATTIC = 'a0000000-0000-4000-8000-000000000002';

/** Monday 16 November 2026 in Johannesburg, 13:20 there (11:20 UTC). */
const NOW = new Date('2026-11-16T11:20:00Z');

function visit(
  at: string,
  printers: Array<[string, 'clear' | 'spool_change' | 'look']>,
  locationId = TOWER,
) {
  return {
    locationId,
    opensAt: at,
    at,
    windowEndsAt: null,
    userIds: [],
    printers: printers.map(([printerId, action]) => ({
      printerId,
      readyAt: at,
      action,
      doneAt: at,
      likelyNext: null,
    })),
  };
}

function forecast(visits: ReturnType<typeof visit>[]): VisitForecast {
  return {
    locations: [
      { locationId: TOWER, visits: visits.filter((one) => one.locationId === TOWER) },
      { locationId: ATTIC, visits: visits.filter((one) => one.locationId === ATTIC) },
    ],
    advice: {},
    onHold: false,
    computedAt: NOW.toISOString(),
  } as VisitForecast;
}

function printer(id: string, name: string, state: string, locationId = TOWER) {
  return { id, name, state, needsCheck: null, coolingUntil: null, location: { id: locationId } };
}

function snapshot(overrides: Partial<DaySnapshot> = {}): DaySnapshot {
  return {
    language: 'en',
    timeZone: 'Africa/Johannesburg',
    date: '2026-11-16',
    parts: ['when_to_go', 'visits_today', 'who_will_be_there', 'farm_now'],
    several: false,
    locations: [{ id: TOWER, name: 'Cat tower' }],
    forecast: forecast([
      visit('2026-11-16T12:00:00Z', [
        ['luna', 'clear'],
        ['mittens', 'clear'],
        ['tiger', 'spool_change'],
      ]),
      visit('2026-11-16T15:40:00Z', [['luna', 'clear']]),
      visit('2026-11-16T19:15:00Z', [['mittens', 'clear']]),
    ]),
    onMyWay: [{ locationId: TOWER, userId: 'u-whiskers', username: 'whiskers' }],
    past: ['2026-11-16T06:30:00Z', '2026-11-16T09:10:00Z'],
    people: [
      {
        userId: 'u-ginger',
        username: 'ginger',
        stretches: [{ from: '2026-11-16T14:00:00Z', to: '2026-11-16T17:00:00Z' }],
        breaks: [],
        away: false,
      },
      {
        userId: 'u-whiskers',
        username: 'whiskers',
        stretches: [{ from: '2026-11-16T08:00:00Z', to: '2026-11-16T13:00:00Z' }],
        breaks: [{ from: '2026-11-16T10:30:00Z', to: '2026-11-16T11:00:00Z' }],
        away: false,
      },
      { userId: 'u-pumpkin', username: 'pumpkin', stretches: [], breaks: [], away: true },
    ],
    printers: [
      printer('luna', 'Luna', 'awaiting_clear'),
      printer('mittens', 'Mittens', 'printing'),
      printer('tiger', 'Tiger', 'error'),
      printer('nala', 'Nala', 'printing', ATTIC),
    ],
    actors: new Map([
      ['u-whiskers', '1001'],
      ['u-ginger', '1002'],
    ]),
    ...overrides,
  };
}

/** The pieces of the text an entity of `type` covers, in order. */
function marked(message: HeadMessage, type: string): string[] {
  return message.entities
    .filter((entity) => entity.type === type)
    .map((entity) => message.text.slice(entity.offset, entity.offset + entity.length));
}

describe('the head message of a Telegram group’s day thread', () => {
  it('says when to go, the visits of the day, who will be there and the farm now', () => {
    const message = headMessage(snapshot(), NOW);
    expect(message.text).toBe(
      [
        'Monday 16 November',
        'Updates itself; the bot replies to it below.',
        '',
        'When to go',
        'Next visit at 14:00',
        'Luna, Mittens: clear the plate · Tiger: load a spool',
        'whiskers is going',
        '',
        'Visits today',
        '08:30  11:10  14:00  17:40  21:15',
        '',
        'Who will be there',
        'whiskers 10:00–15:00, break 12:30–13:00',
        'ginger 16:00–19:00',
        'pumpkin not coming today',
        '',
        'Farm now',
        'Printers: printing 1, waiting to be cleared 1, error 1',
        'Problem: Tiger',
      ].join('\n'),
    );
    expect(marked(message, 'bold')).toEqual([
      'Monday 16 November',
      'When to go',
      'Next visit at 14:00',
      'Visits today',
      '14:00',
      'Who will be there',
      'Farm now',
      'Problem: Tiger',
    ]);
    expect(marked(message, 'italic')).toEqual(['Updates itself; the bot replies to it below.']);
    expect(marked(message, 'strikethrough')).toEqual(['08:30', '11:10']);
    expect(marked(message, 'text_mention')).toEqual(['whiskers', 'whiskers', 'ginger']);
    expect(
      message.entities
        .filter((entity) => entity.type === 'text_mention')
        .map((entity) => (entity.type === 'text_mention' ? entity.user.id : null)),
    ).toEqual([1001, 1001, 1002]);
  });

  it('carries the visit buttons and the presence buttons', () => {
    const { rows } = headMessage(snapshot(), NOW);
    expect(rows.map((row) => row.map((button) => button.text))).toEqual([
      ['I’m going', 'Not going'],
      ['Staying until…', 'Coming…', 'Break…'],
      ['Leaving now', 'Not coming today', 'Dropping by…'],
    ]);
    expect(rows[0]?.map((button) => button.data)).toEqual([
      `on_my_way:${TOWER}`,
      `on_my_way_cancel:${TOWER}`,
    ]);
    expect(rows.slice(1).flatMap((row) => row.map((button) => button.data))).toEqual([
      'dp:staying',
      'dp:coming',
      'dp:break',
      'dp:leaving',
      'dp:skip',
      'dp:dropby',
    ]);
  });

  it('says there is no need to go, and leaves out what the settings turn off', () => {
    const none = headMessage(
      snapshot({ forecast: forecast([]), past: [], parts: ['when_to_go', 'visits_today'] }),
      NOW,
    );
    expect(none.text).toBe(
      [
        'Monday 16 November',
        'Updates itself; the bot replies to it below.',
        '',
        'When to go',
        'No need to go to the farm now.',
        '',
        'Visits today',
        'No visits planned today.',
      ].join('\n'),
    );
    expect(none.rows).toEqual([]);
  });

  it('writes Ukrainian in a Ukrainian farm', () => {
    const message = headMessage(snapshot({ language: 'uk', parts: ['when_to_go'] }), NOW);
    expect(message.text).toBe(
      [
        'Понеділок, 16 листопада',
        'Оновлюється само; бот відповідає на нього нижче.',
        '',
        'Коли йти',
        'Наступний обхід о 14:00',
        'Luna, Mittens: зняти плиту · Tiger: поставити котушку',
        'Йде whiskers',
      ].join('\n'),
    );
    expect(marked(message, 'text_mention')).toEqual(['whiskers']);
    expect(message.rows[0]?.map((button) => button.text)).toEqual(['Я йду', 'Не йду']);
  });

  it('counts offsets in UTF-16, as Telegram does', () => {
    const message = headMessage(
      snapshot({
        parts: ['who_will_be_there'],
        people: [
          {
            userId: 'u-whiskers',
            username: '🐈 whiskers',
            stretches: [{ from: '2026-11-16T08:00:00Z', to: '2026-11-16T13:00:00Z' }],
            breaks: [],
            away: false,
          },
        ],
      }),
      NOW,
    );
    expect(marked(message, 'text_mention')).toEqual(['🐈 whiskers']);
  });

  it('reads back the times it struck through and the next one', () => {
    expect(shownTimes(headMessage(snapshot(), NOW))).toEqual({
      struck: ['08:30', '11:10'],
      next: '14:00',
    });
  });
});
