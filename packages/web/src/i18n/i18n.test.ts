import { msg } from '@lingui/core/macro';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  activateLocale,
  fetchFarmLanguage,
  i18n,
  initialLocale,
  loadLocale,
  pickLocale,
  switchLocale,
} from './i18n.ts';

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

  it('shows the language it showed last when the farm does not answer, such as offline', async () => {
    activateLocale('uk');
    activateLocale('en');
    activateLocale('uk');
    expect(localStorage.getItem('pb.locale')).toBeNull();
    expect(await initialLocale(async () => null)).toBe('uk');
    expect(await initialLocale(async () => 'en')).toBe('en');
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

describe('loading the messages', () => {
  afterEach(() => localStorage.clear());

  it("loads a language's messages once", async () => {
    const first = loadLocale('uk');
    expect(loadLocale('uk')).toBe(first);
    await first;
    activateLocale('uk');
    expect(i18n._(msg`Close`)).toBe('Закрити');
  });

  it('switchLocale loads, then switches and remembers', async () => {
    await switchLocale('uk', true);
    expect(i18n.locale).toBe('uk');
    expect(localStorage.getItem('pb.locale')).toBe('uk');
    expect(document.documentElement.lang).toBe('uk');
  });

  it('activateLocale refuses a language that is not loaded', async () => {
    vi.resetModules();
    const fresh = await import('./i18n.ts');
    expect(() => fresh.activateLocale('uk')).toThrow('The messages of uk are not loaded');
  });
});

describe('messages split along the chunks of a build', () => {
  /** The messages files of a build, by address. */
  const files: Record<string, Record<string, string>> = {
    '/assets/messages-en-whiskers.json': { pbCat: 'Cat' },
    '/assets/messages-uk-whiskers.json': { pbCat: 'Кіт' },
    '/assets/messages-en-mittens.json': { pbMouse: 'Laser mouse' },
    '/assets/messages-uk-mittens.json': { pbMouse: 'Лазерна миша' },
  };
  const whiskers = {
    en: '/assets/messages-en-whiskers.json',
    uk: '/assets/messages-uk-whiskers.json',
  };
  const mittens = {
    en: '/assets/messages-en-mittens.json',
    uk: '/assets/messages-uk-mittens.json',
  };
  const answer = async (url: string) => Response.json({ messages: files[url] });
  let fetcher = vi.fn(answer);

  /** A fresh copy of the module in a build whose loaded chunks named `parts`. */
  async function built(...parts: Record<string, string>[]) {
    vi.resetModules();
    globalThis.__pbMessageParts = parts;
    vi.stubGlobal('fetch', fetcher);
    return import('./i18n.ts');
  }

  /** What a chunk the build splits does first: names its messages, then waits for them. */
  async function chunkArrives(part: Record<string, string>) {
    globalThis.__pbMessageParts?.push(part);
    await globalThis.__pbLoadMessageParts?.();
  }

  beforeEach(() => {
    fetcher = vi.fn(answer);
  });

  afterEach(() => {
    globalThis.__pbMessageParts = undefined;
    globalThis.__pbLoadMessageParts = undefined;
    vi.unstubAllGlobals();
    vi.useRealTimers();
    localStorage.clear();
  });

  it('loads the messages of the chunks loaded so far, in the language asked for only', async () => {
    const fresh = await built(whiskers);
    await fresh.loadLocale('uk');
    fresh.activateLocale('uk');
    expect(fresh.i18n._('pbCat')).toBe('Кіт');
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([whiskers.uk]);
  });

  it('makes a chunk loaded later wait until its messages are here in the language shown', async () => {
    const fresh = await built(whiskers);
    await fresh.switchLocale('uk');
    await chunkArrives(mittens);
    expect(fresh.i18n._('pbMouse')).toBe('Лазерна миша');
    expect(fetcher).not.toHaveBeenCalledWith(mittens.en);
  });

  it('adds the messages of a chunk loaded later without redrawing what is on screen', async () => {
    const fresh = await built(whiskers);
    await fresh.switchLocale('uk');
    const changes = vi.fn();
    const stop = fresh.i18n.on('change', changes);
    await chunkArrives(mittens);
    stop();
    // Nothing on screen shows the new chunk's messages yet; a change would redraw every one of them.
    expect(changes).not.toHaveBeenCalled();
    expect(fresh.i18n._('pbMouse')).toBe('Лазерна миша');
    expect(fresh.i18n._('pbCat')).toBe('Кіт');
  });

  it('loads the messages of every chunk loaded so far when the language switches', async () => {
    const fresh = await built(whiskers);
    await fresh.switchLocale('uk');
    await chunkArrives(mittens);
    await fresh.switchLocale('en');
    expect(fresh.i18n.locale).toBe('en');
    expect(fresh.i18n._('pbCat')).toBe('Cat');
    expect(fresh.i18n._('pbMouse')).toBe('Laser mouse');
  });

  it('switches only once a chunk that arrived during the switch has its messages', async () => {
    const fresh = await built(whiskers);
    await fresh.switchLocale('uk');
    let release = () => {};
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    fetcher.mockImplementation(async (url: string) => {
      if (url === whiskers.en) await slow;
      return answer(url);
    });
    const switching = fresh.switchLocale('en');
    await chunkArrives(mittens);
    release();
    await switching;
    expect(fresh.i18n.locale).toBe('en');
    expect(fresh.i18n._('pbMouse')).toBe('Laser mouse');
  });

  it('keeps trying to load the messages of a chunk until they come', async () => {
    const fresh = await built(whiskers);
    await fresh.switchLocale('uk');
    vi.useFakeTimers();
    fetcher.mockRejectedValueOnce(new TypeError('offline'));
    let done = false;
    const arriving = chunkArrives(mittens).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    await arriving;
    expect(fresh.i18n._('pbMouse')).toBe('Лазерна миша');
  });
});
