import { type Clock, systemClock } from '@plastic-barrel/core';
import { createContext, useContext, useSyncExternalStore } from 'react';

/**
 * The id of the build this page runs (`vite-plugins/build-id.ts`); null on the development server,
 * where Vite brings new code by itself and nothing compares.
 */
export const BUILD_ID: string | null = import.meta.env.PROD
  ? (import.meta.env.VITE_PB_BUILD_ID ?? null)
  : null;

/** What `BuildWatch.newBuild` names when a chunk did not load but the server named no other build. */
export const MISSING_CHUNK = 'missing-chunk';

/**
 * The build this page runs and the build the server serves, which the event stream names first
 * thing on every connection (`build`). They differ once a deploy put a new build on the server. A
 * chunk of this build that the server no longer has says the same before the stream does.
 */
export class BuildWatch {
  readonly own: string | null;
  #server: string | null = null;
  #stale = false;
  readonly #listeners = new Set<() => void>();

  constructor(own: string | null) {
    this.own = own;
  }

  /** The id of the build the server serves, or null when it named none. */
  get server(): string | null {
    return this.#server;
  }

  setServer(id: string | null): void {
    if (id === this.#server) return;
    this.#server = id;
    this.#changed();
  }

  /** Records that a chunk of this build did not load: the server has another build. */
  markStale(): void {
    if (this.#stale) return;
    this.#stale = true;
    this.#changed();
  }

  /**
   * The build a reload would bring, to name the reload by: the server's when it differs from this
   * page's, else `MISSING_CHUNK` after a chunk did not load, else null while this page is current.
   * Always null on the development server.
   */
  newBuild(): string | null {
    if (this.own === null) return null;
    if (this.#server !== null && this.#server !== this.own) return this.#server;
    return this.#stale ? MISSING_CHUNK : null;
  }

  /** Whether the server serves another build than this page runs. */
  isNewer(): boolean {
    return this.newBuild() !== null;
  }

  #changed(): void {
    for (const listener of this.#listeners) listener();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
}

/** The app's own watch, which the event stream fills. */
export const buildWatch = new BuildWatch(BUILD_ID);

/** Where screens read the watch; tests hand in their own. */
export const BuildContext = createContext<BuildWatch>(buildWatch);

/** The id of the newer build the server serves, or null while this page runs the server's build. */
export function useNewBuild(): string | null {
  const watch = useContext(BuildContext);
  return useSyncExternalStore(watch.subscribe, () => watch.newBuild());
}

/** What reloading needs from the browser; the window's own by default. */
export interface ReloadPage {
  /** `sessionStorage`, or null where the browser refuses it. */
  storage(): Pick<Storage, 'getItem' | 'setItem'> | null;
  reload(): void;
  /** Loads the page at `href` in full. */
  open(href: string): void;
}

export const browserPage: ReloadPage = {
  storage: () => {
    try {
      return sessionStorage;
    } catch {
      return null;
    }
  },
  reload: () => location.reload(),
  open: (href) => location.assign(href),
};

/** A reload for the same new build waits this long after the last one. */
export const BUILD_RELOAD_GAP_MS = 10 * 60_000;
/** A reload after a chunk that did not load waits this long after the last one. */
export const CHUNK_RELOAD_GAP_MS = 60_000;

const BUILD_KEY = 'pb.reload.build';
const CHUNK_KEY = 'pb.reload.chunk';

let reloading = false;

/** Whether this page asked the browser to reload it; the page under way shows "Loading…". */
export function isReloading(): boolean {
  return reloading;
}

/** Forgets that a reload was asked for, for tests. */
export function resetReloading(): void {
  reloading = false;
}

/**
 * Reloads the page unless `key` stamped another reload less than `gapMs` ago. A browser that keeps no
 * stamp gets no reload, so a page that keeps failing never reloads itself in a loop.
 */
function reloadOnce(
  key: string,
  value: string,
  gapMs: number,
  page: ReloadPage,
  clock: Clock,
  href?: string,
) {
  if (reloading) return true;
  const storage = page.storage();
  if (storage === null) return false;
  const now = clock.now().getTime();
  try {
    const last = JSON.parse(storage.getItem(key) ?? 'null') as { value?: unknown; at?: unknown };
    if (last?.value === value && typeof last.at === 'number' && now - last.at < gapMs) return false;
    storage.setItem(key, JSON.stringify({ value, at: now }));
  } catch {
    return false;
  }
  reloading = true;
  if (href === undefined) page.reload();
  else page.open(href);
  return true;
}

export interface BuildReload {
  /** The page to load in full instead of this one, such as the one a person is moving to. */
  href?: string;
  page?: ReloadPage;
  clock?: Clock;
}

/**
 * Reloads the page, or loads `href`, to take the build `id` the server serves, at most once per
 * build in `BUILD_RELOAD_GAP_MS`: a page that comes back still on the old build, as when the service
 * worker answered for a server that was restarting, does not reload again and again.
 */
export function reloadForBuild(
  id: string,
  { href, page = browserPage, clock = systemClock }: BuildReload = {},
) {
  return reloadOnce(BUILD_KEY, id, BUILD_RELOAD_GAP_MS, page, clock, href);
}

/**
 * Reloads the page after a chunk did not load, at most once in `CHUNK_RELOAD_GAP_MS`. The chunk is
 * usually of an older build that the server no longer has; a second failure within that time is
 * something else, and the page shows its error.
 */
export function reloadAfterChunkError(page = browserPage, clock: Clock = systemClock) {
  return reloadOnce(CHUNK_KEY, 'chunk', CHUNK_RELOAD_GAP_MS, page, clock);
}

/** Whether an error says a chunk of the app's code did not load. */
export function isChunkError(error: unknown): boolean {
  const message = (error as { message?: unknown } | null)?.message;
  if (typeof message !== 'string') return false;
  return [
    'Failed to fetch dynamically imported module',
    'error loading dynamically imported module',
    'Importing a module script failed',
    'Unable to preload CSS',
  ].some((start) => message.startsWith(start));
}

/**
 * Counts a chunk that Vite could not load (`vite:preloadError`) as a new build on the server. It
 * reloads nothing by itself: a link only hovered preloads its page, and the person may be typing in a
 * form. The page offers a reload and the next move to another page loads it in full; a page whose
 * code fails while it opens reloads through `RouteError`.
 */
export function markStaleOnPreloadError(
  target: Pick<EventTarget, 'addEventListener'>,
  watch = buildWatch,
): void {
  target.addEventListener('vite:preloadError', () => watch.markStale());
}
