import { useEffect } from 'react';

/**
 * What one screen shows of the farm, so the event stream sends what it needs: `live` printers get
 * their temperatures and progress every second (a printer page), `shown` ones every ten seconds (the
 * farm page, the walk); `'all'` is every printer. Printers no screen names still send their changes
 * of state, never their readings. docs/api/events.md, `watch`.
 */
export interface PrinterNeed {
  live?: readonly string[];
  shown?: readonly string[] | 'all';
}

/** The `watch` message the stream gets. `shown: null` is every printer. */
export interface WatchMessage {
  type: 'watch';
  live: string[];
  shown: string[] | null;
  forecast: boolean;
}

/**
 * The needs of the screens on display, and who listens for a change. One registry per app: the
 * stream hook reads it, screens write to it.
 */
export class WatchRegistry {
  #needs = new Map<symbol, PrinterNeed>();
  #forecast = false;
  #listeners = new Set<() => void>();

  /** Puts a screen's need in until the returned function takes it out. */
  add(need: PrinterNeed): () => void {
    const key = Symbol('need');
    this.#needs.set(key, need);
    this.#changed();
    return () => {
      this.#needs.delete(key);
      this.#changed();
    };
  }

  /** Whether a screen shows the visit forecast. */
  setForecast(forecast: boolean): void {
    if (forecast === this.#forecast) return;
    this.#forecast = forecast;
    this.#changed();
  }

  message(): WatchMessage {
    const live = new Set<string>();
    let shown: Set<string> | null = new Set<string>();
    for (const need of this.#needs.values()) {
      for (const id of need.live ?? []) live.add(id);
      if (need.shown === 'all') shown = null;
      else if (shown !== null) for (const id of need.shown ?? []) shown.add(id);
    }
    return {
      type: 'watch',
      live: [...live].sort(),
      shown: shown === null ? null : [...shown].sort(),
      forecast: this.#forecast,
    };
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #changed(): void {
    for (const listener of this.#listeners) listener();
  }
}

export const watchRegistry = new WatchRegistry();

/**
 * Says which printers this screen shows while it is mounted. The ids may come in any order and as a
 * new array on every render; only a change of the set itself counts.
 */
export function useWatchPrinters(need: PrinterNeed, registry: WatchRegistry = watchRegistry): void {
  const live = [...(need.live ?? [])].sort().join(',');
  const shown = need.shown === 'all' ? 'all' : [...(need.shown ?? [])].sort().join(',');
  useEffect(() => {
    const split = (ids: string) => (ids === '' ? [] : ids.split(','));
    return registry.add({ live: split(live), shown: shown === 'all' ? 'all' : split(shown) });
  }, [registry, live, shown]);
}
