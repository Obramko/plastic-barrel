import { describe, expect, it } from 'vitest';
import { activateLocale, i18n } from '../../i18n/i18n.ts';
import { SCHEDULER_HELP, SCHEDULER_SETTING_KEYS } from './texts.ts';

/** The scheduler's description of a setting in the given language. */
function helpIn(locale: 'en' | 'uk', key: (typeof SCHEDULER_SETTING_KEYS)[number]): string {
  activateLocale(locale);
  return i18n._(SCHEDULER_HELP[key]);
}

describe('the scheduler setting texts', () => {
  it('has a description in both languages for every scheduler setting', () => {
    expect(SCHEDULER_SETTING_KEYS).toHaveLength(16);
    for (const key of SCHEDULER_SETTING_KEYS) {
      const english = helpIn('en', key);
      const ukrainian = helpIn('uk', key);
      expect(english, key).not.toBe('');
      expect(ukrainian, key).not.toBe('');
      expect(ukrainian, key).not.toBe(english);
    }
    activateLocale('en');
  });

  it('says that the preheat and the start mesh are never less than the printer needs', () => {
    expect(helpIn('en', 'preheatMin')).toMatch(/never less/);
    expect(helpIn('en', 'startMeshMin')).toMatch(/never less/);
    activateLocale('en');
  });
});
