import { describe, expect, it } from 'vitest';
import { helpHref } from './HelpLink.tsx';

describe('the address of the help', () => {
  it('opens the docs in the language the app is in', () => {
    expect(helpHref('en')).toBe('/docs/');
    expect(helpHref('uk')).toBe('/docs/uk/');
  });

  it('falls back to English for a language the docs do not have', () => {
    expect(helpHref('pseudo')).toBe('/docs/');
  });
});
