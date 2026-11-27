import type { VisitForecast } from '@plastic-barrel/channel-kit';
import { describe, expect, it } from 'vitest';
import type { CardWidget, ChatMessage } from './chat-types.ts';
import { type DaySnapshot, headMessage, nextVisit, shownTimes } from './head.ts';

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
      { userId: 'u-socks', username: 'socks', stretches: [], breaks: [], away: false },
    ],
    printers: [
      printer('luna', 'Luna', 'awaiting_clear'),
      printer('mittens', 'Mittens', 'printing'),
      printer('tiger', 'Tiger', 'error'),
      printer('nala', 'Nala', 'printing', ATTIC),
    ],
    actors: new Map([
      ['u-whiskers', 'users/1001'],
      ['u-ginger', 'users/1002'],
    ]),
    ...overrides,
  };
}

/** Each section of the card: its header and the text and buttons of its widgets. */
function sections(message: ChatMessage) {
  return (message.cardsV2?.[0]?.card.sections ?? []).map((section) => ({
    header: section.header,
    text: section.widgets.flatMap((widget: CardWidget) =>
      'textParagraph' in widget ? [widget.textParagraph.text] : [],
    ),
    buttons: section.widgets.flatMap((widget: CardWidget) =>
      'buttonList' in widget ? widget.buttonList.buttons.map((button) => button.text) : [],
    ),
  }));
}

describe('the head message of the day thread', () => {
  it('says when to go, the visits of the day, who will be there and the farm now', () => {
    const message = headMessage(snapshot(), NOW);
    expect(message.text).toBe('Monday 16 November');
    expect(message.cardsV2?.[0]?.card.header).toEqual({
      title: 'Monday 16 November',
      subtitle: 'Updates itself; replies are in the thread below.',
    });
    expect(sections(message)).toEqual([
      {
        header: 'When to go',
        text: [
          '<b>Next visit at 14:00</b><br>Luna, Mittens: clear the plate · Tiger: load a spool<br><users/1001> is going',
        ],
        buttons: ['I’m going', 'Not going'],
      },
      {
        header: 'Visits today',
        text: ['<s>08:30</s>  <s>11:10</s>  <b>14:00</b>  17:40  21:15'],
        buttons: [],
      },
      {
        header: 'Who will be there',
        text: [
          '<users/1001> 10:00–15:00, break 12:30–13:00<br><users/1002> 16:00–19:00<br>pumpkin not coming today',
        ],
        buttons: [],
      },
      {
        header: 'Farm now',
        text: [
          expect.stringMatching(
            /^Printers: printing 1, waiting to be cleared 1, error 1<br><font color="#d93025">Problem: Tiger<\/font>$/,
          ),
        ],
        buttons: [],
      },
    ]);
  });

  it('says there is no need to go when no visit is planned, and that a due visit is now', () => {
    const none = headMessage(snapshot({ forecast: forecast([]), past: [] }), NOW);
    expect(sections(none)[0]?.text).toEqual(['<b>No need to go to the farm now.</b>']);
    expect(sections(none)[0]?.buttons).toEqual([]);
    expect(sections(none)[1]?.text).toEqual(['No visits planned today.']);
    const due = headMessage(
      snapshot({ forecast: forecast([visit('2026-11-16T11:00:00Z', [['luna', 'clear']])]) }),
      NOW,
    );
    expect(sections(due)[0]?.text[0]).toMatch(/^<b>Visit now<\/b>/);
  });

  it('leaves out the parts the settings turn off, and names the location with several', () => {
    const message = headMessage(
      snapshot({
        parts: ['when_to_go', 'farm_now'],
        several: true,
        locations: [{ id: ATTIC, name: 'Attic' }],
        forecast: forecast([visit('2026-11-16T13:00:00Z', [['nala', 'look']], ATTIC)]),
      }),
      NOW,
    );
    expect(sections(message).map((section) => section.header)).toEqual(['When to go', 'Farm now']);
    expect(sections(message)[0]?.text[0]).toBe(
      '<b>Next visit at 15:00 at Attic</b><br>Nala: see why it is paused',
    );
    expect(sections(message)[1]?.text[0]).toBe('Printers: printing 1');
  });

  it('counts a printer out of service apart and names no problem on it', () => {
    const message = headMessage(
      snapshot({
        parts: ['farm_now'],
        printers: [
          printer('mittens', 'Mittens', 'printing'),
          { ...printer('luna', 'Luna', 'awaiting_clear'), mode: 'out_of_service' },
          { ...printer('tiger', 'Tiger', 'error'), mode: 'out_of_service' },
        ],
      }),
      NOW,
    );
    expect(sections(message)[0]?.text[0]).toBe('Printers: printing 1, out of service 2');
  });

  it('writes Ukrainian in a Ukrainian farm', () => {
    const message = headMessage(snapshot({ language: 'uk' }), NOW);
    expect(message.text).toBe('Понеділок, 16 листопада');
    expect(sections(message).map((section) => section.header)).toEqual([
      'Коли йти',
      'Обходи сьогодні',
      'Хто буде',
      'Ферма зараз',
    ]);
    expect(sections(message)[0]?.text[0]).toBe(
      '<b>Наступний обхід о 14:00</b><br>Luna, Mittens: зняти плиту · Tiger: поставити котушку<br>Йде <users/1001>',
    );
    expect(sections(message)[2]?.text[0]).toContain('pumpkin сьогодні не прийде');
    expect(sections(message)[0]?.buttons).toEqual(['Я йду', 'Не йду']);
  });

  it('finds the next visit and reads back the times it struck through', () => {
    expect(nextVisit(snapshot())?.at).toBe('2026-11-16T12:00:00Z');
    expect(shownTimes(headMessage(snapshot(), NOW))).toEqual({
      struck: ['08:30', '11:10'],
      next: '14:00',
    });
  });
});
