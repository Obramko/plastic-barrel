import { FakeClock } from '@plastic-barrel/core';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BUILD_RELOAD_GAP_MS,
  BuildWatch,
  CHUNK_RELOAD_GAP_MS,
  isChunkError,
  isReloading,
  MISSING_CHUNK,
  markStaleOnPreloadError,
  type ReloadPage,
  reloadAfterChunkError,
  reloadForBuild,
  resetReloading,
} from './build.ts';

/** A page with its own session storage that counts its reloads; a reload forgets the flag. */
function page(storage: Map<string, string> | null = new Map()) {
  const counted = { reloads: 0 };
  const fake: ReloadPage = {
    storage: () =>
      storage === null
        ? null
        : {
            getItem: (key) => storage.get(key) ?? null,
            setItem: (key, value) => void storage.set(key, value),
          },
    reload: () => {
      counted.reloads += 1;
    },
    open: () => {
      counted.reloads += 1;
    },
  };
  return { fake, counted, storage };
}

afterEach(() => resetReloading());

describe('BuildWatch', () => {
  it('finds a newer build once the server names another one', () => {
    const watch = new BuildWatch('whiskers-1');
    let heard = 0;
    watch.subscribe(() => {
      heard += 1;
    });
    expect(watch.isNewer()).toBe(false);
    watch.setServer('whiskers-1');
    expect(watch.isNewer()).toBe(false);
    watch.setServer('whiskers-2');
    expect(watch.isNewer()).toBe(true);
    watch.setServer('whiskers-2');
    expect(heard).toBe(2);
  });

  it('names the build to load: the server’s, or a missing chunk when the server named none other', () => {
    const watch = new BuildWatch('whiskers-1');
    expect(watch.newBuild()).toBeNull();
    watch.markStale();
    expect(watch.newBuild()).toBe(MISSING_CHUNK);
    watch.setServer('whiskers-2');
    expect(watch.newBuild()).toBe('whiskers-2');
    expect(new BuildWatch(null).markStale()).toBeUndefined();
  });

  it('compares nothing on the development server or when the server names no build', () => {
    const dev = new BuildWatch(null);
    dev.setServer('whiskers-2');
    dev.markStale();
    expect(dev.isNewer()).toBe(false);
    const built = new BuildWatch('whiskers-1');
    built.setServer(null);
    expect(built.isNewer()).toBe(false);
  });
});

describe('reloadForBuild', () => {
  it('reloads once per new build, and again only after a while', () => {
    const clock = new FakeClock(new Date('2026-12-21T09:00:00Z'));
    const { fake, counted } = page();
    expect(reloadForBuild('whiskers-2', { page: fake, clock })).toBe(true);
    expect(isReloading()).toBe(true);
    // The page came back still on the old build.
    resetReloading();
    expect(reloadForBuild('whiskers-2', { page: fake, clock })).toBe(false);
    expect(reloadForBuild('whiskers-3', { page: fake, clock })).toBe(true);
    resetReloading();
    clock.advance(BUILD_RELOAD_GAP_MS);
    expect(reloadForBuild('whiskers-3', { page: fake, clock })).toBe(true);
    expect(counted.reloads).toBe(3);
  });

  it('never reloads where the browser keeps no stamp', () => {
    const { fake, counted } = page(null);
    expect(reloadForBuild('whiskers-2', { page: fake, clock: new FakeClock(new Date()) })).toBe(
      false,
    );
    expect(counted.reloads).toBe(0);
  });
});

describe('reloadAfterChunkError', () => {
  it('reloads once, then lets the error show until a minute has passed', () => {
    const clock = new FakeClock(new Date('2026-12-21T09:00:00Z'));
    const { fake, counted } = page();
    expect(reloadAfterChunkError(fake, clock)).toBe(true);
    resetReloading();
    clock.advance(CHUNK_RELOAD_GAP_MS - 1);
    expect(reloadAfterChunkError(fake, clock)).toBe(false);
    clock.advance(1);
    expect(reloadAfterChunkError(fake, clock)).toBe(true);
    expect(counted.reloads).toBe(2);
  });

  it('asks for one reload however many chunks fail before the page goes', () => {
    const { fake, counted } = page();
    const clock = new FakeClock(new Date());
    expect(reloadAfterChunkError(fake, clock)).toBe(true);
    expect(reloadAfterChunkError(fake, clock)).toBe(true);
    expect(counted.reloads).toBe(1);
  });
});

describe('isChunkError', () => {
  it('knows the browsers’ words for a module that did not load', () => {
    for (const message of [
      'Failed to fetch dynamically imported module: https://farm.cats/assets/FarmPage-old.js',
      'error loading dynamically imported module: https://farm.cats/assets/FarmPage-old.js',
      'Importing a module script failed.',
      'Unable to preload CSS for /assets/FarmPage-old.css',
    ]) {
      expect(isChunkError(new TypeError(message))).toBe(true);
    }
    expect(isChunkError(new Error('The cat ate the chunk'))).toBe(false);
    expect(isChunkError(null)).toBe(false);
  });
});

describe('markStaleOnPreloadError', () => {
  it('counts a chunk that did not load as a new build, and reloads nothing by itself', () => {
    const target = new EventTarget();
    const watch = new BuildWatch('whiskers-1');
    watch.setServer('whiskers-1');
    markStaleOnPreloadError(target, watch);
    // A link only hovered preloads its page: the person may be typing in a form meanwhile.
    const event = new Event('vite:preloadError', { cancelable: true });
    target.dispatchEvent(event);
    expect(watch.newBuild()).toBe(MISSING_CHUNK);
    expect(isReloading()).toBe(false);
    expect(event.defaultPrevented).toBe(false);
  });
});
