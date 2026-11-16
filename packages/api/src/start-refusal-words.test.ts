import { describe, expect, it } from 'vitest';
import { blockEndText, ONE_OFF_REFUSALS, startRefusalWords } from './start-refusal-words.ts';

describe('the words of a start refusal', () => {
  it('says each refusal of a one-off start in English and Ukrainian', () => {
    for (const code of ONE_OFF_REFUSALS) {
      expect(startRefusalWords(code, 'en')).not.toBe(startRefusalWords('cat_nap', 'en'));
      expect(startRefusalWords(code, 'uk')).not.toBe(startRefusalWords('cat_nap', 'uk'));
    }
  });

  it('says them as a printer list beside a file does', () => {
    expect(startRefusalWords('not_cleared', 'en')).toBe('Plate not cleared');
    expect(startRefusalWords('needs_check', 'en')).toBe('Needs a check');
    expect(startRefusalWords('offline', 'en')).toBe('Offline');
    // The farm's own words for the same codes (the web catalog).
    expect(startRefusalWords('not_cleared', 'uk')).toBe('Друк не знято');
    expect(startRefusalWords('needs_check', 'uk')).toBe('Потрібна перевірка');
    expect(startRefusalWords('out_of_service', 'uk')).toBe('Не працює');
    expect(startRefusalWords('offline', 'uk')).toBe('Не на зв’язку');
  });

  it('says that the printer cannot start for a code it does not know', () => {
    expect(startRefusalWords('cat_nap', 'en')).toBe('Cannot start this file');
  });
});

describe('the words of a print block', () => {
  const now = new Date('2026-11-16T23:00:00Z');

  it('says when it ends, with the day when that is not today', () => {
    const today = blockEndText(new Date('2026-11-16T23:30:00Z'), now, 'UTC');
    expect(startRefusalWords('print_blocked', 'en', { blockEnd: today })).toBe(
      'Print block until 23:30',
    );
    const tomorrow = blockEndText(new Date('2026-11-17T08:00:00Z'), now, 'UTC');
    expect(startRefusalWords('print_blocked', 'uk', { blockEnd: tomorrow })).toBe(
      'Діє блокування друку до 17.11 08:00',
    );
    expect(blockEndText(new Date('2026-11-17T08:00:00Z'), now, 'Europe/Paris')).toBe('09:00');
  });

  it('says that a block with no end lasts until someone lifts it', () => {
    expect(startRefusalWords('print_blocked', 'en', { blockEnd: null })).toBe(
      'Print block until someone lifts it',
    );
    expect(startRefusalWords('print_blocked', 'uk', { blockEnd: null })).toBe(
      'Діє блокування друку, доки хтось його не зніме',
    );
  });
});
