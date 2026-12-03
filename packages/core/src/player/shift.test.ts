import { describe, expect, it } from 'vitest';
import { at } from './fixtures.ts';
import { hereAt, type PersonStretch, type QueueShift, shiftFailure } from './shift.ts';

const OFF: QueueShift = { only: [], notOnly: [], someOf: [], noneOf: [] };

function stretch(userId: string | null, from: Date, to: Date): PersonStretch {
  return { userId, from, to };
}

const people: PersonStretch[] = [
  stretch('barsik', at('08:00'), at('22:00')),
  stretch('murka', at('08:00'), at('18:00')),
  stretch('sokil', at('07:00', 1), at('15:00', 1)),
  stretch('murka', at('09:00', 1), at('18:00', 1)),
];

describe('who is here when a plate can be taken off (queue who is on shift spec, "The moment")', () => {
  it('the people whose presence holds that moment', () => {
    expect(hereAt(people, at('12:00'))).toEqual({
      at: at('12:00'),
      userIds: ['barsik', 'murka'],
      unnamed: false,
    });
    expect(hereAt(people, at('20:30')).userIds).toEqual(['barsik']);
  });

  it('a plate of Luna ready at 03:00 is cleared by whoever comes first in the morning', () => {
    expect(hereAt(people, at('03:00', 1))).toEqual({
      at: at('07:00', 1),
      userIds: ['sokil'],
      unnamed: false,
    });
  });

  it('nobody known ahead: nobody is here', () => {
    expect(hereAt(people, at('20:00', 1))).toEqual({ at: null, userIds: [], unnamed: false });
  });

  it('the location’s working hours count as one unknown person', () => {
    const hours = [
      stretch(null, at('08:00'), at('18:00')),
      stretch('murka', at('10:00'), at('12:00')),
    ];
    expect(hereAt(hours, at('11:00'))).toEqual({
      at: at('11:00'),
      userIds: ['murka'],
      unnamed: true,
    });
  });
});

describe('the four lines of who is on shift (spec, "The condition")', () => {
  const barsikAlone = { at: at('20:30'), userIds: ['barsik'], unnamed: false };
  const barsikAndMurka = { at: at('20:30'), userIds: ['barsik', 'murka'], unnamed: false };
  const nobody = { at: null, userIds: [], unnamed: false };
  const hours = { at: at('20:30'), userIds: ['barsik'], unnamed: true };

  it('no filled line: always passes', () => {
    expect(shiftFailure(OFF, nobody)).toBeNull();
  });

  it('Only these people: Barsik passes while Barsik is alone and fails when Murka stays late too', () => {
    const shift = { ...OFF, only: ['barsik'] };
    expect(shiftFailure(shift, barsikAlone)).toBeNull();
    expect(shiftFailure(shift, barsikAndMurka)).toBe('only');
    expect(shiftFailure(shift, nobody)).toBe('only');
    expect(shiftFailure(shift, hours)).toBe('only');
  });

  it('Not only these people: someone outside the list, or the working hours', () => {
    const shift = { ...OFF, notOnly: ['barsik'] };
    expect(shiftFailure(shift, barsikAndMurka)).toBeNull();
    expect(shiftFailure(shift, hours)).toBeNull();
    expect(shiftFailure(shift, barsikAlone)).toBe('notOnly');
    expect(shiftFailure(shift, nobody)).toBe('notOnly');
    expect(shiftFailure(shift, { at: at('20:30'), userIds: ['murka'], unnamed: false })).toBeNull();
  });

  it('Someone of these people: at least one of them is here; others do not matter', () => {
    const shift = { ...OFF, someOf: ['barsik', 'sokil'] };
    expect(shiftFailure(shift, barsikAndMurka)).toBeNull();
    expect(shiftFailure(shift, { ...barsikAlone, userIds: ['murka'] })).toBe('someOf');
    expect(shiftFailure(shift, nobody)).toBe('someOf');
  });

  it('None of these people: none of them is here; nobody passes', () => {
    const shift = { ...OFF, noneOf: ['murka'] };
    expect(shiftFailure(shift, barsikAlone)).toBeNull();
    expect(shiftFailure(shift, nobody)).toBeNull();
    expect(shiftFailure(shift, barsikAndMurka)).toBe('noneOf');
  });

  it('every filled line holds together; the first that fails is named, in the dialog’s order', () => {
    const shift = { only: [], notOnly: ['barsik'], someOf: ['barsik'], noneOf: ['murka'] };
    expect(shiftFailure(shift, { ...barsikAlone, userIds: ['barsik', 'sokil'] })).toBeNull();
    expect(shiftFailure(shift, barsikAlone)).toBe('notOnly');
    expect(shiftFailure(shift, barsikAndMurka)).toBe('noneOf');
  });

  it('a person who left the farm has no presence, so Only that person never passes', () => {
    expect(shiftFailure({ ...OFF, only: ['old-tom'] }, barsikAlone)).toBe('only');
    expect(shiftFailure({ ...OFF, only: ['old-tom'] }, nobody)).toBe('only');
  });
});
