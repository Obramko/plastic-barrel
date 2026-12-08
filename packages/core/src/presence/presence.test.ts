import { describe, expect, it } from 'vitest';
import { localToInstant } from '../local-time.ts';
import type { Presence, PresenceChange } from './model.ts';
import {
  applyPresenceChange,
  hasPresenceData,
  onShift,
  presenceFor,
  presenceWithBreaks,
  type ScheduleInput,
  withDayEnds,
} from './presence.ts';

const ZONE = 'Europe/Paris';
const MIN = 60;
const DROP_IN_S = 20 * MIN;

/** 2026-11-02 is a Monday, 2026-11-06 a Friday. */
const at = (hhmm: string, date = '2026-11-06') => localToInstant(date, hhmm, ZONE);
const show = (date: Date) => date.toISOString();
const stretch = (userId: string | null, from: Date, to: Date): Presence => ({
  locationId: 'farm',
  userId,
  from,
  to,
});
const rows = (presence: Presence[]) =>
  presence.map((p) => `${p.userId ?? 'hours'} ${show(p.from)} ${show(p.to)}`);

const apply = (presence: Presence[], change: PresenceChange, now: Date) =>
  applyPresenceChange(presence, change, now, DROP_IN_S);

describe('applyPresenceChange (spec 4.2)', () => {
  const today = [
    stretch('mittens', at('08:00'), at('14:00')),
    stretch('luna', at('13:00'), at('20:00')),
  ];

  it('stay_until ends the stretch they are in at the new time', () => {
    const change: PresenceChange = {
      kind: 'stay_until',
      userId: 'luna',
      locationId: 'farm',
      until: at('23:00'),
    };
    expect(apply(today, change, at('17:00'))).toEqual([
      stretch('mittens', at('08:00'), at('14:00')),
      stretch('luna', at('13:00'), at('23:00')),
    ]);
  });

  it('stay_until said while away opens a stretch now', () => {
    const change: PresenceChange = {
      kind: 'stay_until',
      userId: 'socks',
      locationId: 'farm',
      until: at('23:00'),
    };
    expect(apply(today, change, at('21:00'))).toContainEqual(
      stretch('socks', at('21:00'), at('23:00')),
    );
  });

  it('leave_at ends the stretch that contains the time, leaving others alone', () => {
    const change: PresenceChange = {
      kind: 'leave_at',
      userId: 'luna',
      locationId: 'farm',
      at: at('18:00'),
    };
    expect(apply(today, change, at('15:00'))).toEqual([
      stretch('mittens', at('08:00'), at('14:00')),
      stretch('luna', at('13:00'), at('18:00')),
    ]);
  });

  it('leave_at now means leaving now', () => {
    const change: PresenceChange = {
      kind: 'leave_at',
      userId: 'luna',
      locationId: 'farm',
      at: at('15:00'),
    };
    expect(apply(today, change, at('15:00'))).toContainEqual(
      stretch('luna', at('13:00'), at('15:00')),
    );
  });

  it('leave_at outside any stretch changes nothing', () => {
    const change: PresenceChange = {
      kind: 'leave_at',
      userId: 'luna',
      locationId: 'farm',
      at: at('22:00'),
    };
    expect(apply(today, change, at('15:00'))).toEqual(today);
  });

  it('not_coming splits a stretch in two', () => {
    const change: PresenceChange = {
      kind: 'not_coming',
      userId: 'luna',
      locationId: 'farm',
      from: at('15:00'),
      to: at('17:00'),
    };
    const changed = apply(today, change, at('09:00'));
    expect(changed.filter((p) => p.userId === 'luna')).toEqual([
      stretch('luna', at('13:00'), at('15:00')),
      stretch('luna', at('17:00'), at('20:00')),
    ]);
    expect(changed).toContainEqual(stretch('mittens', at('08:00'), at('14:00')));
  });

  it('not_coming over a whole stretch removes it', () => {
    const change: PresenceChange = {
      kind: 'not_coming',
      userId: 'mittens',
      locationId: 'farm',
      from: at('00:00'),
      to: at('15:00'),
    };
    expect(apply(today, change, at('01:00')).map((p) => p.userId)).toEqual(['luna']);
  });

  it('coming adds a stretch', () => {
    const change: PresenceChange = {
      kind: 'coming',
      userId: 'socks',
      locationId: 'farm',
      from: at('10:00', '2026-11-07'),
      to: at('20:00', '2026-11-07'),
    };
    expect(apply(today, change, at('09:00'))).toContainEqual(
      stretch('socks', at('10:00', '2026-11-07'), at('20:00', '2026-11-07')),
    );
  });

  it('two drop-ins use dropInS', () => {
    const drop = (hhmm: string): PresenceChange => ({
      kind: 'coming',
      userId: 'socks',
      locationId: 'farm',
      from: at(hhmm),
      to: at(hhmm),
    });
    const changed = apply(apply(today, drop('20:00'), at('09:00')), drop('22:00'), at('09:00'));
    expect(changed.filter((p) => p.userId === 'socks')).toEqual([
      stretch('socks', at('20:00'), at('20:20')),
      stretch('socks', at('22:00'), at('22:20')),
    ]);
  });

  it('a coming that overlaps the same person merges into their stretch', () => {
    const change: PresenceChange = {
      kind: 'coming',
      userId: 'luna',
      locationId: 'farm',
      from: at('19:00'),
      to: at('22:00'),
    };
    expect(apply(today, change, at('09:00')).filter((p) => p.userId === 'luna')).toEqual([
      stretch('luna', at('13:00'), at('22:00')),
    ]);
  });

  it('not_coming for null cuts the location hours only', () => {
    const withHours = [stretch(null, at('08:00'), at('20:00')), ...today];
    const change: PresenceChange = {
      kind: 'not_coming',
      userId: null,
      locationId: 'farm',
      from: at('00:00', '2026-11-07'),
      to: at('23:59', '2026-11-07'),
    };
    expect(apply(withHours, change, at('09:00'))).toHaveLength(withHours.length);
    const today6: PresenceChange = { ...change, from: at('12:00'), to: at('14:00') };
    const cut = apply(withHours, today6, at('09:00'));
    expect(cut.filter((p) => p.userId === null)).toEqual([
      stretch(null, at('08:00'), at('12:00')),
      stretch(null, at('14:00'), at('20:00')),
    ]);
  });

  it('does not touch the same person at another location', () => {
    const elsewhere: Presence = {
      locationId: 'barn',
      userId: 'luna',
      from: at('13:00'),
      to: at('20:00'),
    };
    const change: PresenceChange = {
      kind: 'leave_at',
      userId: 'luna',
      locationId: 'farm',
      at: at('15:00'),
    };
    expect(apply([elsewhere], change, at('14:00'))).toEqual([elsewhere]);
  });

  it('does not change the list it was given', () => {
    const copy = structuredClone(today);
    apply(
      today,
      {
        kind: 'not_coming',
        userId: 'luna',
        locationId: 'farm',
        from: at('15:00'),
        to: at('16:00'),
      },
      at('09:00'),
    );
    expect(today).toEqual(copy);
  });
});

const hoursWeek = (from: string, to: string) =>
  ([1, 2, 3, 4, 5] as const).map((day) => ({ day, from, to }));

function input(extra: Partial<ScheduleInput> = {}): ScheduleInput {
  return {
    locationId: 'farm',
    zone: ZONE,
    hours: [],
    people: [],
    exceptions: [],
    changes: [],
    dropInS: DROP_IN_S,
    ...extra,
  };
}

// The week of Monday 2026-11-02 to Sunday 2026-11-08.
const WEEK_FROM = at('00:00', '2026-11-02');
const WEEK_TO = at('00:00', '2026-11-09');
const NOW = at('09:00', '2026-11-02');

describe('presenceFor', () => {
  it('the horizon is filled from the weekly schedule', () => {
    const luna = { userId: 'luna', mayOperate: true, weekly: hoursWeek('09:00', '17:00') };
    const result = presenceFor(input({ people: [luna] }), WEEK_FROM, WEEK_TO, NOW);
    expect(result).toHaveLength(5);
    expect(result[0]).toEqual({
      locationId: 'farm',
      userId: 'luna',
      from: at('09:00', '2026-11-02'),
      to: at('17:00', '2026-11-02'),
    });
    expect(result[4]?.to).toEqual(at('17:00', '2026-11-06'));
  });

  it('staffed hours make presence of nobody', () => {
    const result = presenceFor(
      input({ hours: [{ day: 5, from: '10:00', to: '16:00' }] }),
      WEEK_FROM,
      WEEK_TO,
      NOW,
    );
    expect(result).toEqual([stretch(null, at('10:00'), at('16:00'))]);
  });

  it("a person's empty schedule inherits nothing", () => {
    const result = presenceFor(
      input({
        hours: hoursWeek('08:00', '18:00'),
        people: [{ userId: 'mittens', mayOperate: true, weekly: [] }],
      }),
      WEEK_FROM,
      WEEK_TO,
      NOW,
    );
    expect(result.filter((p) => p.userId === 'mittens')).toEqual([]);
    expect(result.every((p) => p.userId === null)).toBe(true);
    expect(onShift(result, 'mittens', at('12:00'), 0)).toBe(false);
  });

  it('a person without printers.operate makes no presence', () => {
    const result = presenceFor(
      input({
        people: [{ userId: 'tiger', mayOperate: false, weekly: hoursWeek('09:00', '17:00') }],
        exceptions: [
          {
            userId: 'tiger',
            date: '2026-11-06',
            kind: 'present',
            from: '09:00',
            to: '12:00',
          },
        ],
        changes: [
          {
            kind: 'coming',
            userId: 'tiger',
            locationId: 'farm',
            from: at('09:00'),
            to: at('12:00'),
          },
        ],
      }),
      WEEK_FROM,
      WEEK_TO,
      NOW,
    );
    expect(result).toEqual([]);
  });

  it("people's presence never narrows the hours", () => {
    const result = presenceFor(
      input({
        hours: hoursWeek('08:00', '18:00'),
        people: [{ userId: 'luna', mayOperate: true, weekly: hoursWeek('10:00', '12:00') }],
      }),
      at('00:00'),
      at('23:59'),
      NOW,
    );
    expect(rows(result)).toEqual([
      `hours ${show(at('08:00'))} ${show(at('18:00'))}`,
      `luna ${show(at('10:00'))} ${show(at('12:00'))}`,
    ]);
  });

  it('an off exception removes the day', () => {
    const luna = { userId: 'luna', mayOperate: true, weekly: hoursWeek('09:00', '17:00') };
    const result = presenceFor(
      input({
        people: [luna],
        exceptions: [{ userId: 'luna', date: '2026-11-04', kind: 'off' }],
      }),
      WEEK_FROM,
      WEEK_TO,
      NOW,
    );
    expect(result).toHaveLength(4);
    expect(result.map((p) => p.from)).not.toContainEqual(at('09:00', '2026-11-04'));
  });

  it('an off exception on the hours removes the hours of that day only', () => {
    const luna = { userId: 'luna', mayOperate: true, weekly: hoursWeek('09:00', '17:00') };
    const result = presenceFor(
      input({
        hours: hoursWeek('08:00', '18:00'),
        people: [luna],
        exceptions: [{ userId: null, date: '2026-11-04', kind: 'off' }],
      }),
      WEEK_FROM,
      WEEK_TO,
      NOW,
    );
    expect(result.filter((p) => p.userId === null)).toHaveLength(4);
    expect(result.filter((p) => p.userId === 'luna')).toHaveLength(5);
  });

  it('an off exception removes a night stretch that starts that day', () => {
    const result = presenceFor(
      input({
        hours: [{ day: 3, from: '22:00', to: '06:00' }],
        exceptions: [{ userId: null, date: '2026-11-04', kind: 'off' }],
      }),
      WEEK_FROM,
      WEEK_TO,
      NOW,
    );
    expect(result).toEqual([]);
  });

  it('a present exception adds a stretch to a day off', () => {
    const result = presenceFor(
      input({
        people: [{ userId: 'luna', mayOperate: true, weekly: hoursWeek('09:00', '17:00') }],
        exceptions: [
          { userId: 'luna', date: '2026-11-07', kind: 'present', from: '10:00', to: '14:00' },
        ],
      }),
      WEEK_FROM,
      WEEK_TO,
      NOW,
    );
    expect(result).toHaveLength(6);
    expect(result.at(-1)).toEqual(
      stretch('luna', at('10:00', '2026-11-07'), at('14:00', '2026-11-07')),
    );
  });

  it('a present exception without times adds nothing', () => {
    const result = presenceFor(
      input({
        people: [{ userId: 'luna', mayOperate: true, weekly: [] }],
        exceptions: [{ userId: 'luna', date: '2026-11-07', kind: 'present' }],
      }),
      WEEK_FROM,
      WEEK_TO,
      NOW,
    );
    expect(result).toEqual([]);
  });

  it('not_coming for the hours leaves no presence tomorrow (I12)', () => {
    const result = presenceFor(
      input({
        hours: hoursWeek('08:00', '18:00'),
        people: [{ userId: 'luna', mayOperate: true, weekly: hoursWeek('09:00', '17:00') }],
        changes: [
          {
            kind: 'not_coming',
            userId: null,
            locationId: 'farm',
            from: at('00:00', '2026-11-03'),
            to: at('00:00', '2026-11-04'),
          },
          {
            kind: 'not_coming',
            userId: 'luna',
            locationId: 'farm',
            from: at('00:00', '2026-11-03'),
            to: at('00:00', '2026-11-04'),
          },
        ],
      }),
      at('00:00', '2026-11-03'),
      at('00:00', '2026-11-04'),
      NOW,
    );
    expect(result).toEqual([]);
  });

  it('applies changes in the order they were said', () => {
    const base = {
      people: [{ userId: 'luna', mayOperate: true, weekly: hoursWeek('09:00', '17:00') }],
    };
    const stay: PresenceChange = {
      kind: 'stay_until',
      userId: 'luna',
      locationId: 'farm',
      until: at('22:00'),
    };
    const leave: PresenceChange = {
      kind: 'leave_at',
      userId: 'luna',
      locationId: 'farm',
      at: at('15:00'),
    };
    const now = at('12:00');
    const from = at('00:00');
    const to = at('23:59');
    expect(presenceFor(input({ ...base, changes: [stay, leave] }), from, to, now)).toEqual([
      stretch('luna', at('09:00'), at('15:00')),
    ]);
    expect(presenceFor(input({ ...base, changes: [leave, stay] }), from, to, now)).toEqual([
      stretch('luna', at('09:00'), at('22:00')),
    ]);
  });

  it('ignores changes of other locations', () => {
    const result = presenceFor(
      input({
        changes: [
          {
            kind: 'coming',
            userId: 'luna',
            locationId: 'barn',
            from: at('09:00'),
            to: at('12:00'),
          },
        ],
      }),
      WEEK_FROM,
      WEEK_TO,
      NOW,
    );
    expect(result).toEqual([]);
  });

  it('keeps different people apart where they overlap', () => {
    const week = hoursWeek('09:00', '17:00');
    const result = presenceFor(
      input({
        people: [
          { userId: 'luna', mayOperate: true, weekly: week },
          { userId: 'mittens', mayOperate: true, weekly: week },
        ],
      }),
      at('00:00'),
      at('23:59'),
      NOW,
    );
    expect(result.map((p) => p.userId).sort()).toEqual(['luna', 'mittens']);
  });

  it('leaves out stretches that do not reach the horizon', () => {
    const result = presenceFor(
      input({ hours: hoursWeek('09:00', '17:00') }),
      at('18:00'),
      at('23:00'),
      NOW,
    );
    expect(result).toEqual([]);
  });

  it('follows daylight saving', () => {
    // The clocks go back on 2026-10-25: Sunday 00:00 to 06:00 lasts seven hours.
    const result = presenceFor(
      input({ hours: [{ day: 7, from: '00:00', to: '06:00' }] }),
      at('00:00', '2026-10-25'),
      at('23:00', '2026-10-25'),
      at('00:00', '2026-10-25'),
    );
    expect(result).toHaveLength(1);
    expect((result[0]?.to.getTime() ?? 0) - (result[0]?.from.getTime() ?? 0)).toBe(7 * 3600_000);
  });

  it('a change keeps the time it was said', () => {
    const luna = { userId: 'luna', mayOperate: true, weekly: hoursWeek('09:00', '17:00') };
    // Said at 16:00, inside the stretch: it stretches that one rather than opening one at 20:00.
    const stay = {
      kind: 'stay_until' as const,
      userId: 'luna',
      locationId: 'farm',
      until: at('22:00'),
      saidAt: at('16:00'),
    };
    const result = presenceFor(
      input({ people: [luna], changes: [stay] }),
      at('00:00'),
      at('23:59'),
      at('20:00'),
    );
    expect(result).toEqual([stretch('luna', at('09:00'), at('22:00'))]);
  });
});

describe('presenceFor with weekly breaks (spec 4.1b)', () => {
  const lunch = { days: [1, 2, 3, 4, 5] as Array<1 | 2 | 3 | 4 | 5>, from: '12:40', to: '13:40' };
  const luna = {
    userId: 'luna',
    mayOperate: true,
    weekly: hoursWeek('09:00', '18:00'),
    breaks: [lunch],
  };
  const day = (changes: ScheduleInput['changes'] = [], extra: Partial<ScheduleInput> = {}) =>
    presenceFor(input({ people: [luna], changes, ...extra }), at('00:00'), at('23:59'), NOW);

  it("a break cuts the person's weekly stretches on its days", () => {
    expect(day()).toEqual([
      stretch('luna', at('09:00'), at('12:40')),
      stretch('luna', at('13:40'), at('18:00')),
    ]);
  });

  it('a break leaves the days it does not name alone', () => {
    const result = presenceFor(
      input({ people: [{ ...luna, breaks: [{ ...lunch, days: [1] }] }] }),
      at('00:00'),
      at('23:59'),
      NOW,
    );
    expect(result).toEqual([stretch('luna', at('09:00'), at('18:00'))]);
  });

  it('a break cuts the staffed hours', () => {
    const result = presenceFor(
      input({ hours: hoursWeek('08:00', '18:00'), hoursBreaks: [lunch] }),
      at('00:00'),
      at('23:59'),
      NOW,
    );
    expect(result).toEqual([
      stretch(null, at('08:00'), at('12:40')),
      stretch(null, at('13:40'), at('18:00')),
    ]);
  });

  it('a break leaves a present exception whole', () => {
    // Saturday is not in the week; the extra Saturday keeps its lunch hour.
    const saturday = '2026-11-07';
    const result = presenceFor(
      input({
        people: [{ ...luna, breaks: [{ ...lunch, days: [1, 2, 3, 4, 5, 6, 7] }] }],
        exceptions: [
          { userId: 'luna', date: saturday, kind: 'present', from: '10:00', to: '16:00' },
        ],
      }),
      at('00:00', saturday),
      at('23:59', saturday),
      NOW,
    );
    expect(result).toEqual([stretch('luna', at('10:00', saturday), at('16:00', saturday))]);
  });

  it('a break outside the hours changes nothing', () => {
    const result = presenceFor(
      input({ people: [{ ...luna, breaks: [{ ...lunch, from: '19:00', to: '20:00' }] }] }),
      at('00:00'),
      at('23:59'),
      NOW,
    );
    expect(result).toEqual([stretch('luna', at('09:00'), at('18:00'))]);
  });

  it('leaving before the break ends the whole day', () => {
    const leave: PresenceChange = {
      kind: 'leave_at',
      userId: 'luna',
      locationId: 'farm',
      at: at('11:00'),
    };
    expect(day([{ ...leave, saidAt: at('11:00') }])).toEqual([
      stretch('luna', at('09:00'), at('11:00')),
    ]);
  });

  it('leaving during the break ends the day at its start', () => {
    const leave: PresenceChange = {
      kind: 'leave_at',
      userId: 'luna',
      locationId: 'farm',
      at: at('13:00'),
    };
    expect(day([{ ...leave, saidAt: at('13:00') }])).toEqual([
      stretch('luna', at('09:00'), at('12:40')),
    ]);
  });

  it('staying before the break moves the end of the day and keeps the break', () => {
    const stay: PresenceChange = {
      kind: 'stay_until',
      userId: 'luna',
      locationId: 'farm',
      until: at('20:00'),
    };
    expect(day([{ ...stay, saidAt: at('10:00') }])).toEqual([
      stretch('luna', at('09:00'), at('12:40')),
      stretch('luna', at('13:40'), at('20:00')),
    ]);
  });

  it('a coming over the break wins over it', () => {
    const coming: PresenceChange = {
      kind: 'coming',
      userId: 'luna',
      locationId: 'farm',
      from: at('12:00'),
      to: at('14:00'),
    };
    expect(day([{ ...coming, saidAt: at('08:00') }])).toEqual([
      stretch('luna', at('09:00'), at('18:00')),
    ]);
  });

  it('a one-off break is not_coming from now to its end', () => {
    const away: PresenceChange = {
      kind: 'not_coming',
      userId: 'luna',
      locationId: 'farm',
      from: at('15:00'),
      to: at('15:30'),
    };
    expect(day([{ ...away, saidAt: at('15:00') }])).toEqual([
      stretch('luna', at('09:00'), at('12:40')),
      stretch('luna', at('13:40'), at('15:00')),
      stretch('luna', at('15:30'), at('18:00')),
    ]);
  });
});

describe('presenceWithBreaks (spec 4.1b)', () => {
  const lunch = { days: [1, 2, 3, 4, 5] as Array<1 | 2 | 3 | 4 | 5>, from: '12:40', to: '13:40' };
  const luna = {
    userId: 'luna',
    mayOperate: true,
    weekly: hoursWeek('09:00', '18:00'),
    breaks: [lunch],
  };
  const breaks = (changes: ScheduleInput['changes'] = [], extra: Partial<ScheduleInput> = {}) =>
    presenceWithBreaks(input({ people: [luna], changes, ...extra }), at('00:00'), at('23:59'), NOW)
      .breaks;
  const notComing = (from: string, to: string): PresenceChange => ({
    kind: 'not_coming',
    userId: 'luna',
    locationId: 'farm',
    from: at(from),
    to: at(to),
  });

  it('a weekly break shows as a break, not as an end of the shift', () => {
    expect(breaks()).toEqual([stretch('luna', at('12:40'), at('13:40'))]);
  });

  it('a break of the staffed hours belongs to nobody', () => {
    const result = presenceWithBreaks(
      input({ hours: hoursWeek('08:00', '18:00'), hoursBreaks: [lunch] }),
      at('00:00'),
      at('23:59'),
      NOW,
    );
    expect(result.breaks).toEqual([stretch(null, at('12:40'), at('13:40'))]);
  });

  it('leaving before the break leaves no break', () => {
    const leave: PresenceChange = {
      kind: 'leave_at',
      userId: 'luna',
      locationId: 'farm',
      at: at('11:00'),
    };
    expect(breaks([{ ...leave, saidAt: at('11:00') }])).toEqual([]);
  });

  it('a coming over the break leaves no break', () => {
    const coming: PresenceChange = {
      kind: 'coming',
      userId: 'luna',
      locationId: 'farm',
      from: at('12:00'),
      to: at('14:00'),
    };
    expect(breaks([{ ...coming, saidAt: at('08:00') }])).toEqual([]);
  });

  it('"Break until…" said on shift is a break', () => {
    expect(breaks([{ ...notComing('15:00', '15:30'), saidAt: at('15:00') }])).toEqual([
      stretch('luna', at('12:40'), at('13:40')),
      stretch('luna', at('15:00'), at('15:30')),
    ]);
  });

  it('"Break until…" said during lunch makes one longer break', () => {
    expect(breaks([{ ...notComing('13:00', '14:15'), saidAt: at('13:00') }])).toEqual([
      stretch('luna', at('12:40'), at('14:15')),
    ]);
  });

  it('not coming said away from the shift is no break', () => {
    const tomorrow = { ...notComing('15:00', '15:30'), saidAt: at('20:00', '2026-11-05') };
    expect(breaks([tomorrow])).toEqual([stretch('luna', at('12:40'), at('13:40'))]);
  });

  it('a break past the end of the shift is no break', () => {
    expect(breaks([{ ...notComing('17:00', '19:00'), saidAt: at('17:00') }])).toEqual([
      stretch('luna', at('12:40'), at('13:40')),
    ]);
  });

  it('a break the person does not come back from is no break', () => {
    expect(
      breaks([
        { ...notComing('15:00', '15:30'), saidAt: at('10:00') },
        { ...notComing('15:30', '18:00'), saidAt: at('11:00') },
      ]),
    ).toEqual([stretch('luna', at('12:40'), at('13:40'))]);
  });

  it('a stretch that reaches past the end of the span keeps its break', () => {
    // Monday 00:00 to Wednesday 10:00: Wednesday's 09:00 to 18:00 reaches past the end.
    const result = presenceWithBreaks(
      input({ people: [luna] }),
      at('00:00', '2026-11-02'),
      at('10:00', '2026-11-04'),
      NOW,
    );
    expect(result.presence.at(-1)).toEqual(
      stretch('luna', at('09:00', '2026-11-04'), at('12:40', '2026-11-04')),
    );
  });
});

describe('onShift', () => {
  const presence = [
    stretch('luna', at('13:00'), at('20:00')),
    stretch(null, at('08:00'), at('21:00')),
  ];

  it('is true while a stretch of the person holds the time', () => {
    expect(onShift(presence, 'luna', at('15:00'), 0)).toBe(true);
    expect(onShift(presence, 'luna', at('12:59'), 0)).toBe(false);
  });

  it('is true within the tolerance after a shift ends', () => {
    expect(onShift(presence, 'luna', at('20:15'), 20 * MIN)).toBe(true);
    expect(onShift(presence, 'luna', at('20:21'), 20 * MIN)).toBe(false);
  });

  it('does not count the staffed hours or other people', () => {
    expect(onShift(presence, 'mittens', at('15:00'), 20 * MIN)).toBe(false);
  });
});

describe('hasPresenceData (H5)', () => {
  it('is false for a location that knows nothing', () => {
    expect(hasPresenceData(input())).toBe(false);
    expect(
      hasPresenceData(input({ people: [{ userId: 'luna', mayOperate: true, weekly: [] }] })),
    ).toBe(false);
  });

  it('is true with hours, a schedule, an exception or a change', () => {
    expect(hasPresenceData(input({ hours: hoursWeek('08:00', '18:00') }))).toBe(true);
    expect(
      hasPresenceData(
        input({
          people: [{ userId: 'luna', mayOperate: true, weekly: hoursWeek('08:00', '18:00') }],
        }),
      ),
    ).toBe(true);
    expect(
      hasPresenceData(input({ exceptions: [{ userId: null, date: '2026-11-04', kind: 'off' }] })),
    ).toBe(true);
    expect(
      hasPresenceData(
        input({
          changes: [
            {
              kind: 'coming',
              userId: 'luna',
              locationId: 'farm',
              from: at('09:00'),
              to: at('12:00'),
            },
          ],
        }),
      ),
    ).toBe(true);
  });
});

describe('a flexible end (shift-end spec 2)', () => {
  const ann = (latest: string, extra: Record<string, unknown> = {}) => ({
    userId: 'ann',
    mayOperate: true,
    weekly: ([1, 2, 3, 4, 5] as const).map((day) => ({ day, from: '09:00', to: '18:00', latest })),
    ...extra,
  });
  const friday = (people: ScheduleInput['people'], changes: ScheduleInput['changes'] = []) =>
    presenceFor(input({ people, changes }), at('00:00'), at('23:59'), at('08:00'));
  const ends = (presence: Presence[]) =>
    presence.map(
      (p) => `${p.userId ?? 'hours'} ${show(p.to)} ${p.latestEnd ? show(p.latestEnd) : '-'}`,
    );

  it("Ann's 09:00 to 18:00, maybe until 23:00, ends at 18:00 with a latest end of 23:00", () => {
    expect(ends(friday([ann('23:00')]))).toEqual([`ann ${show(at('18:00'))} ${show(at('23:00'))}`]);
  });

  it('a latest end at or before the start of the day falls on the next day', () => {
    expect(ends(friday([ann('01:30')]))).toEqual([
      `ann ${show(at('18:00'))} ${show(at('01:30', '2026-11-07'))}`,
    ]);
  });

  it('lunch keeps the latest end on the afternoon only', () => {
    const lunch = { days: [5] as Array<5>, from: '12:40', to: '13:40' };
    expect(ends(friday([ann('23:00', { breaks: [lunch] })]))).toEqual([
      `ann ${show(at('12:40'))} -`,
      `ann ${show(at('18:00'))} ${show(at('23:00'))}`,
    ]);
  });

  it('stay_until makes the end known', () => {
    const change = {
      kind: 'stay_until' as const,
      userId: 'ann',
      locationId: 'farm',
      until: at('19:20'),
      saidAt: at('15:00'),
    };
    expect(ends(friday([ann('23:00')], [change]))).toEqual([`ann ${show(at('19:20'))} -`]);
  });

  it('leave_at makes the end known', () => {
    const change = {
      kind: 'leave_at' as const,
      userId: 'ann',
      locationId: 'farm',
      at: at('17:00'),
      saidAt: at('15:00'),
    };
    expect(ends(friday([ann('23:00')], [change]))).toEqual([`ann ${show(at('17:00'))} -`]);
  });

  it('a not_coming over the end makes it known, one inside the shift does not', () => {
    const over = {
      kind: 'not_coming' as const,
      userId: 'ann',
      locationId: 'farm',
      from: at('17:00'),
      to: at('20:00'),
      saidAt: at('15:00'),
    };
    expect(ends(friday([ann('23:00')], [over]))).toEqual([`ann ${show(at('17:00'))} -`]);
    const inside = { ...over, from: at('15:00'), to: at('15:30') };
    expect(ends(friday([ann('23:00')], [inside]))).toEqual([
      `ann ${show(at('15:00'))} -`,
      `ann ${show(at('18:00'))} ${show(at('23:00'))}`,
    ]);
  });

  it("a coming on another day leaves today's latest end alone", () => {
    const tomorrow = {
      kind: 'coming' as const,
      userId: 'ann',
      locationId: 'farm',
      from: at('10:00', '2026-11-07'),
      to: at('12:00', '2026-11-07'),
      saidAt: at('15:00'),
    };
    expect(ends(friday([ann('23:00')], [tomorrow])).slice(0, 1)).toEqual([
      `ann ${show(at('18:00'))} ${show(at('23:00'))}`,
    ]);
  });

  it('a present exception and the staffed hours have none', () => {
    const result = presenceFor(
      input({
        hours: hoursWeek('08:00', '20:00'),
        people: [{ userId: 'ann', mayOperate: true, weekly: [] }],
        exceptions: [
          { userId: 'ann', date: '2026-11-06', kind: 'present', from: '10:00', to: '18:00' },
        ],
      }),
      at('00:00'),
      at('23:59'),
      at('08:00'),
    );
    expect(result.every((p) => p.latestEnd === undefined)).toBe(true);
  });
});

describe('other hours on a date (presence calendar spec 9.4)', () => {
  const ann = {
    userId: 'ann',
    mayOperate: true,
    weekly: ([1, 2, 3, 4, 5] as const).map((day) => ({ day, from: '09:00', to: '18:00' })),
    breaks: [{ days: [5] as Array<5>, from: '12:40', to: '13:40' }],
  };
  const friday = (exceptions: ScheduleInput['exceptions'], hours: ScheduleInput['hours'] = []) =>
    presenceFor(input({ people: [ann], hours, exceptions }), at('00:00'), at('23:59'), at('08:00'));
  const spans = (presence: Presence[]) =>
    presence.map(
      (p) =>
        `${p.userId ?? 'hours'} ${show(p.from)}-${show(p.to)} ${p.latestEnd ? show(p.latestEnd) : '-'}`,
    );

  it('a present exception adds to the week', () => {
    const extra = { userId: 'ann', date: '2026-11-06', kind: 'present' as const };
    expect(spans(friday([{ ...extra, from: '19:00', to: '21:00' }]))).toEqual([
      `ann ${show(at('09:00'))}-${show(at('12:40'))} -`,
      `ann ${show(at('13:40'))}-${show(at('18:00'))} -`,
      `ann ${show(at('19:00'))}-${show(at('21:00'))} -`,
    ]);
  });

  it('one instead of the week takes its place, without its breaks, and may have a flexible end', () => {
    const other = {
      userId: 'ann',
      date: '2026-11-06',
      kind: 'present' as const,
      from: '14:00',
      to: '18:00',
      latest: '20:00',
      instead: true,
    };
    expect(spans(friday([other]))).toEqual([
      `ann ${show(at('14:00'))}-${show(at('18:00'))} ${show(at('20:00'))}`,
    ]);
  });

  it('the staffed hours take other hours the same way', () => {
    const other = {
      userId: null,
      date: '2026-11-06',
      kind: 'present' as const,
      from: '10:00',
      to: '14:00',
      instead: true,
    };
    expect(
      spans(friday([other], hoursWeek('09:00', '18:00'))).filter((s) => s.startsWith('hours')),
    ).toEqual([`hours ${show(at('10:00'))}-${show(at('14:00'))} -`]);
  });
});

describe('working hours where someone may be there (location hours mode spec 2)', () => {
  const SAT = '2026-11-07';
  const sat = (hhmm: string) => at(hhmm, SAT);
  const attic = (extra: Partial<ScheduleInput> = {}) =>
    input({ hours: [{ day: 6, from: '10:00', to: '18:00' }], ...extra });
  const murka = (from: string, to: string, day: 5 | 6 = 6) => ({
    userId: 'murka',
    mayOperate: true,
    weekly: [{ day, from, to }],
  });
  const saturday = (data: ScheduleInput) =>
    rows(presenceFor(data, at('00:00', SAT), at('00:00', '2026-11-08'), NOW));

  it('without the mode, the hours and people add up as before', () => {
    expect(saturday(attic({ people: [murka('10:00', '16:00')] }))).toEqual([
      `murka ${show(sat('10:00'))} ${show(sat('16:00'))}`,
      `hours ${show(sat('10:00'))} ${show(sat('18:00'))}`,
    ]);
  });

  it('with nobody on that day, the location hours count', () => {
    expect(saturday(attic({ assumedDays: [6] }))).toEqual([
      `hours ${show(sat('10:00'))} ${show(sat('18:00'))}`,
    ]);
  });

  it("anyone's hours on that day take the place of the whole day", () => {
    expect(saturday(attic({ assumedDays: [6], people: [murka('12:00', '16:00')] }))).toEqual([
      `murka ${show(sat('12:00'))} ${show(sat('16:00'))}`,
    ]);
    expect(saturday(attic({ assumedDays: [6], people: [murka('10:00', '19:00')] }))).toEqual([
      `murka ${show(sat('10:00'))} ${show(sat('19:00'))}`,
    ]);
  });

  it('a drop-in told to the bot takes the place of the day too', () => {
    const coming: PresenceChange & { saidAt: Date } = {
      kind: 'coming',
      userId: 'barsik',
      locationId: 'farm',
      from: sat('13:00'),
      to: sat('14:00'),
      saidAt: sat('09:00'),
    };
    const barsik = { userId: 'barsik', mayOperate: true, weekly: [] };
    expect(saturday(attic({ assumedDays: [6], people: [barsik], changes: [coming] }))).toEqual([
      `barsik ${show(sat('13:00'))} ${show(sat('14:00'))}`,
    ]);
  });

  it('when everyone on that day is not coming, the location hours come back', () => {
    const off = attic({
      assumedDays: [6],
      people: [murka('12:00', '16:00')],
      exceptions: [{ userId: 'murka', date: SAT, kind: 'off' }],
    });
    expect(saturday(off)).toEqual([`hours ${show(sat('10:00'))} ${show(sat('18:00'))}`]);
    const said = attic({
      assumedDays: [6],
      people: [murka('12:00', '16:00')],
      changes: [
        {
          kind: 'not_coming',
          userId: 'murka',
          locationId: 'farm',
          from: sat('00:00'),
          to: at('00:00', '2026-11-08'),
          saidAt: at('20:00', '2026-11-06'),
        },
      ],
    });
    expect(saturday(said)).toEqual([`hours ${show(sat('10:00'))} ${show(sat('18:00'))}`]);
  });

  it('a stretch belongs to the day it starts on', () => {
    const night = attic({ assumedDays: [6], people: [murka('22:00', '02:00', 5)] });
    expect(saturday(night)).toEqual([
      `murka ${show(at('22:00'))} ${show(sat('02:00'))}`,
      `hours ${show(sat('10:00'))} ${show(sat('18:00'))}`,
    ]);
  });

  it('someone who may not operate takes nothing away', () => {
    const guest = { ...murka('12:00', '16:00'), mayOperate: false };
    expect(saturday(attic({ assumedDays: [6], people: [guest] }))).toEqual([
      `hours ${show(sat('10:00'))} ${show(sat('18:00'))}`,
    ]);
  });

  it('other days keep someone always there', () => {
    const week = input({
      hours: [
        { day: 5, from: '09:00', to: '20:00' },
        { day: 6, from: '10:00', to: '18:00' },
      ],
      assumedDays: [6],
      people: [murka('10:00', '16:00', 5)],
    });
    const friday = rows(presenceFor(week, at('00:00'), at('00:00', SAT), NOW));
    expect(friday).toEqual([
      `hours ${show(at('09:00'))} ${show(at('20:00'))}`,
      `murka ${show(at('10:00'))} ${show(at('16:00'))}`,
    ]);
  });
});

describe('withDayEnds (dashboard shift ends)', () => {
  const ends = (presence: Presence[]) =>
    withDayEnds(presence, ZONE).map(
      (p) => `${p.userId ?? 'hours'} ${show(p.from)} until ${show(p.dayEnd)}`,
    );

  it('gives every stretch of a day the end of the last one, past a break', () => {
    const lunch = [
      stretch('luna', at('09:00'), at('12:40')),
      stretch('luna', at('13:40'), at('17:00')),
    ];
    expect(ends(lunch)).toEqual([
      `luna ${show(at('09:00'))} until ${show(at('17:00'))}`,
      `luna ${show(at('13:40'))} until ${show(at('17:00'))}`,
    ]);
  });

  it('keeps people, the working hours and days apart', () => {
    const presence = [
      stretch(null, at('08:00'), at('20:00')),
      stretch('luna', at('09:00'), at('13:00')),
      stretch('tom', at('10:00'), at('22:00')),
      stretch('luna', at('09:00', '2026-11-07'), at('18:00', '2026-11-07')),
    ];
    expect(ends(presence)).toEqual([
      `hours ${show(at('08:00'))} until ${show(at('20:00'))}`,
      `luna ${show(at('09:00'))} until ${show(at('13:00'))}`,
      `tom ${show(at('10:00'))} until ${show(at('22:00'))}`,
      `luna ${show(at('09:00', '2026-11-07'))} until ${show(at('18:00', '2026-11-07'))}`,
    ]);
  });

  it('counts a stretch past midnight with the day it starts on', () => {
    const night = [
      stretch('luna', at('20:00'), at('02:00', '2026-11-07')),
      stretch('luna', at('09:00', '2026-11-07'), at('12:00', '2026-11-07')),
    ];
    expect(ends(night)).toEqual([
      `luna ${show(at('20:00'))} until ${show(at('02:00', '2026-11-07'))}`,
      `luna ${show(at('09:00', '2026-11-07'))} until ${show(at('12:00', '2026-11-07'))}`,
    ]);
  });
});
