import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchFarmLanguage, initialLocale, pickLocale } from './i18n.ts';

describe('pickLocale', () => {
  it('prefers the remembered choice', () => {
    expect(pickLocale('uk', 'en', ['en-GB'])).toBe('uk');
  });

  it('takes the farm language when nothing is remembered', () => {
    expect(pickLocale(null, 'uk', ['en-GB'])).toBe('uk');
    expect(pickLocale('xx', 'uk', ['en-GB'])).toBe('uk');
  });

  it('falls back to the first browser language the app has', () => {
    expect(pickLocale(null, null, ['de-DE', 'uk-UA', 'en'])).toBe('uk');
    expect(pickLocale('xx', 'xx', ['en-US'])).toBe('en');
  });

  it('defaults to English', () => {
    expect(pickLocale(null, null, ['de', 'fr'])).toBe('en');
  });
});

describe('initialLocale', () => {
  afterEach(() => localStorage.clear());

  it('asks for the farm language when nothing is remembered', async () => {
    const farm = vi.fn(async () => 'uk');
    expect(await initialLocale(farm)).toBe('uk');
    expect(farm).toHaveBeenCalledOnce();
  });

  it('keeps a remembered choice without asking the farm', async () => {
    localStorage.setItem('pb.locale', 'en');
    const farm = vi.fn(async () => 'uk');
    expect(await initialLocale(farm)).toBe('en');
    expect(farm).not.toHaveBeenCalled();
  });
});

describe('fetchFarmLanguage', () => {
  it('reads the language the server answers', async () => {
    const fetcher = vi.fn(async () => Response.json({ language: 'uk' }));
    expect(await fetchFarmLanguage(fetcher)).toBe('uk');
    expect(fetcher).toHaveBeenCalledWith('/api/settings/language', expect.anything());
  });

  it('gives nothing when the server refuses or cannot be reached', async () => {
    expect(await fetchFarmLanguage(async () => new Response(null, { status: 404 }))).toBeNull();
    expect(
      await fetchFarmLanguage(async () => {
        throw new TypeError('offline');
      }),
    ).toBeNull();
  });

  it('stops waiting after the time it is given', async () => {
    const hanging = (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    expect(await fetchFarmLanguage(hanging, 10)).toBeNull();
  });
});
