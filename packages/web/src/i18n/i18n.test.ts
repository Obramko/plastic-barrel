import { describe, expect, it } from 'vitest';
import { pickLocale } from './i18n.ts';

describe('pickLocale', () => {
  it('prefers the remembered choice', () => {
    expect(pickLocale('uk', ['en-GB'])).toBe('uk');
  });

  it('falls back to the first browser language the app has', () => {
    expect(pickLocale(null, ['de-DE', 'uk-UA', 'en'])).toBe('uk');
    expect(pickLocale('xx', ['en-US'])).toBe('en');
  });

  it('defaults to English', () => {
    expect(pickLocale(null, ['de', 'fr'])).toBe('en');
  });
});
