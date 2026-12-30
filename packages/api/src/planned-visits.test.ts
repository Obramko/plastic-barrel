import { describe, expect, it } from 'vitest';
import { aboutTime, mayTell, type PlannedMessage, plannedFor } from './planned-visits.ts';

const at = (time: string) => new Date(`2026-10-26T${time}:00Z`);

const message = (over: Partial<PlannedMessage>): PlannedMessage => ({
  at: at('10:19'),
  about: false,
  printers: [],
  runouts: [],
  soonest: null,
  onSiteThen: ['ann'],
  ...over,
});
const plates = message({});
const withRunouts = message({ at: at('08:55'), about: true, soonest: at('08:55') });
const runoutsOnly = message({ at: null, onSiteThen: [] });
const ann = { notice: 'visit' as const, userId: 'ann', onSite: true, answers: false };

describe('the message about a planned visit (spool runout warning design)', () => {
  it('takes the spools as a visit or keeps to the plates, as the chat chose', () => {
    const messages = { plates, withRunouts, runoutsOnly: null };
    expect(plannedFor(messages, ann)).toBe(withRunouts);
    expect(plannedFor(messages, { ...ann, notice: 'line' })).toBe(plates);
    expect(plannedFor(messages, { ...ann, userId: null, onSite: false })).toBe(withRunouts);
  });

  it('shows the visit with the spools when there is no visit to the plates to put a line in', () => {
    const line = { ...ann, notice: 'line' as const };
    expect(plannedFor({ plates: null, withRunouts, runoutsOnly: null }, line)).toBe(withRunouts);
    // Ann is gone by 10:19 and here at 08:55.
    const late = message({ onSiteThen: ['bob'] });
    expect(plannedFor({ plates: late, withRunouts, runoutsOnly: null }, line)).toBe(withRunouts);
  });

  it('a person who leaves before the spools run out still hears of the plates', () => {
    const later = message({ at: at('10:30'), about: true, onSiteThen: [] });
    expect(plannedFor({ plates, withRunouts: later, runoutsOnly: null }, ann)).toBe(plates);
  });

  it('tells who is there of spools that run out any moment when no visit is planned', () => {
    const messages = { plates: null, withRunouts: null, runoutsOnly };
    expect(plannedFor(messages, ann)).toBe(runoutsOnly);
    expect(plannedFor(messages, { ...ann, onSite: false })).toBeNull();
    expect(plannedFor({ ...messages, plates }, ann)).toBe(plates);
  });

  it('waits after the last work, but not past the runout, and is off at 0', () => {
    const work = at('08:20');
    expect(mayTell(plates, work, 15, at('08:34'))).toBe(false);
    expect(mayTell(plates, work, 15, at('08:35'))).toBe(true);
    expect(mayTell(withRunouts, work, 15, at('08:21'))).toBe(false);
    expect(mayTell(message({ soonest: at('08:30') }), work, 15, at('08:21'))).toBe(true);
    expect(mayTell(message({ soonest: at('08:30') }), work, 0, at('08:40'))).toBe(false);
    expect(mayTell(plates, null, 15, at('08:21'))).toBe(true);
  });

  it('says a likely time to five minutes, and never at or past the visit it comes before', () => {
    expect(aboutTime(at('08:57'))).toEqual(at('08:55'));
    expect(aboutTime(at('08:58'))).toEqual(at('09:00'));
    expect(aboutTime(at('10:18'), at('10:19'))).toEqual(at('10:15'));
    expect(aboutTime(at('08:58'), at('10:19'))).toEqual(at('09:00'));
  });
});
