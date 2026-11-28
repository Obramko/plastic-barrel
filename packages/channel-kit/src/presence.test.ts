import { describe, expect, it } from 'vitest';
import { parsePresence, presenceWords } from './presence.ts';

const parse = (command: Parameters<typeof parsePresence>[0], typed: string) =>
  parsePresence(command, presenceWords(typed));

describe('parsePresence reads times as the web app does', () => {
  it('takes an hour alone and the separators a phone keyboard has', () => {
    for (const typed of ['18', '18:00', '18.00', '18-00', '18 00', '1800']) {
      expect(parse('staying', typed)).toEqual({ kind: 'staying', time: '18:00' });
    }
    expect(parse('staying', '18 30')).toEqual({ kind: 'staying', time: '18:30' });
    expect(parse('break', '930')).toEqual({ kind: 'break', time: '09:30' });
    expect(parse('leaving', '17.45')).toEqual({ kind: 'leaving', time: '17:45' });
    expect(parse('leaving', 'now')).toEqual({ kind: 'leaving', time: null });
  });

  it('refuses what is no time of day', () => {
    for (const typed of ['25', '18:75', 'soon', '18 30 00', '8.5']) {
      expect(parse('staying', typed)).toBeNull();
    }
  });

  it('reads a range of two such times, split where only one split works', () => {
    const range = (from: string, to: string) => ({ kind: 'coming', day: 'today', from, to });
    expect(parse('coming', '10:00-20:00')).toEqual(range('10:00', '20:00'));
    expect(parse('coming', '10-20')).toEqual(range('10:00', '20:00'));
    expect(parse('coming', '10 20')).toEqual(range('10:00', '20:00'));
    expect(parse('coming', '10.30 - 20.00')).toEqual(range('10:30', '20:00'));
    expect(parse('coming', '10 30 20 00')).toEqual(range('10:30', '20:00'));
    expect(parse('dropby', 'tomorrow 9-13')).toEqual({
      ...range('09:00', '13:00'),
      kind: 'dropby',
      day: 'tomorrow',
    });
    // "10 20 21" is 10:00 to 20:21 or 10:20 to 21:00: refused rather than guessed.
    expect(parse('coming', '10 20 21')).toBeNull();
    expect(parse('coming', '10')).toBeNull();
  });

  it('takes one time for a drop-by, which then lasts as long as the farm says a drop-in does', () => {
    expect(parse('dropby', '20:00')).toEqual({
      kind: 'dropby',
      day: 'today',
      from: '20:00',
      to: '20:00',
    });
    expect(parse('dropby', 'tomorrow 9')).toEqual({
      kind: 'dropby',
      day: 'tomorrow',
      from: '09:00',
      to: '09:00',
    });
    // Two words that make a range stay a range.
    expect(parse('dropby', '10 20')).toMatchObject({ from: '10:00', to: '20:00' });
    expect(parse('coming', '20:00')).toBeNull();
  });
});
