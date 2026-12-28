import type { Bed, Point } from '@plastic-barrel/nest';
import type { Engine } from './engine.ts';
import type { SearchRefusal, SearchTask } from './layouts.ts';
import { type Found, MOST, missing, NOTHING, type Wanted } from './plan.ts';

/** What a search is for. Another one of these is another search, which starts anew. */
export type SearchFor = Pick<SearchTask, 'settings' | 'farmBed' | 'items' | 'spacing'>;

export interface SearchView {
  /** `stopped` by a person, `failed` when the worker broke off. */
  state: 'waiting' | 'searching' | 'ended' | 'stopped' | 'refused' | 'failed';
  found: Found;
  /** The bed laid out on, and where its corner is on the slicer's bed; null until it is known. */
  bed: { bed: Bed; offset: Point } | null;
  refusal: SearchRefusal | null;
  /** False once the denser search could not run. */
  dense: boolean;
}

interface Entry {
  for: SearchFor;
  wanted: Wanted;
  view: SearchView;
  /** How many searches were started, which makes each try other layouts. */
  runs: number;
  stop: (() => void) | null;
}

/** Each search takes a seed of this many numbers for itself. */
const SEEDS = 1000;

/**
 * The searches of the page, one for each printer and project, a few at a time. A change of the
 * wanted counts goes on from what was found; a search is only started for what is still missing.
 */
export class Searches {
  readonly #start: Engine['search'];
  readonly #limit: number;
  readonly #entries = new Map<string, Entry>();
  readonly #listeners = new Set<() => void>();
  #view: ReadonlyMap<string, SearchView> = new Map();
  #changed = false;

  constructor(start: Engine['search'], limit: number) {
    this.#start = start;
    this.#limit = limit;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly view = (): ReadonlyMap<string, SearchView> => this.#view;

  /** Makes the running searches the wanted ones, by key. */
  update(wants: ReadonlyMap<string, { for: SearchFor; wanted: Wanted }>): void {
    for (const [key, entry] of this.#entries) {
      if (wants.has(key)) continue;
      entry.stop?.();
      this.#entries.delete(key);
      this.#changed = true;
    }
    for (const [key, { for: what, wanted }] of wants) {
      const entry = this.#entries.get(key);
      if (entry === undefined) {
        const view: SearchView = {
          state: 'waiting',
          found: NOTHING,
          bed: null,
          refusal: null,
          dense: true,
        };
        this.#entries.set(key, { for: what, wanted, view, runs: 0, stop: null });
        this.#changed = true;
      } else if (JSON.stringify(entry.wanted) !== JSON.stringify(wanted)) {
        entry.wanted = wanted;
        const { state } = entry.view;
        // A search that broke off waits for "Search more", unless nothing is missing any more.
        const broken = state === 'failed' && missing(entry.view.found, wanted) !== null;
        if (state !== 'refused' && !broken) this.#again(entry);
      }
    }
    this.#pump();
  }

  /** Ends a search and keeps what it found. */
  enough(key: string): void {
    const entry = this.#entries.get(key);
    if (entry === undefined) return;
    entry.stop?.();
    entry.stop = null;
    this.#set(entry, { state: 'stopped', found: { ...entry.view.found, aimed: MOST } });
    this.#pump();
  }

  /** Looks for more than was found, with other layouts than before. */
  more(key: string): void {
    const entry = this.#entries.get(key);
    if (entry === undefined) return;
    this.#set(entry, { found: { ...entry.view.found, aimed: entry.view.found.most } });
    this.#again(entry);
    this.#pump();
  }

  close(): void {
    for (const entry of this.#entries.values()) entry.stop?.();
    this.#entries.clear();
  }

  #again(entry: Entry) {
    const { view } = entry;
    if (missing(view.found, entry.wanted) !== null) {
      entry.stop?.();
      entry.stop = null;
      this.#set(entry, { state: 'waiting' });
    } else if (entry.stop !== null || view.state === 'failed') {
      entry.stop?.();
      entry.stop = null;
      this.#set(entry, { state: 'ended' });
    }
  }

  #pump() {
    const running = () => [...this.#entries.values()].filter((entry) => entry.stop !== null).length;
    for (const entry of this.#entries.values()) {
      if (running() >= this.#limit) break;
      if (entry.view.state === 'waiting') this.#run(entry);
    }
    this.#tell();
  }

  #run(entry: Entry) {
    const { found } = entry.view;
    const need = missing(found, entry.wanted);
    if (need === null) {
      this.#set(entry, { state: 'ended' });
      return;
    }
    const placements = found.beds.get(found.most);
    entry.runs += 1;
    this.#set(entry, { state: 'searching' });
    const task: SearchTask = {
      ...entry.for,
      ...need,
      known: placements === undefined ? null : { sets: found.most, placements },
      seed: entry.runs * SEEDS,
    };
    const stop = this.#start(
      task,
      (event) => {
        // A message may still be on its way from a search that was ended.
        if (entry.stop !== stop) return;
        const now = entry.view.found;
        switch (event.kind) {
          case 'bed':
            this.#set(entry, { bed: { bed: event.bed, offset: event.offset } });
            break;
          case 'layout': {
            const beds = new Map(now.beds).set(event.sets, event.placements);
            const most = Math.max(now.most, event.sets);
            this.#set(entry, { found: { ...now, beds, most } });
            break;
          }
          case 'refused':
            entry.stop = null;
            this.#set(entry, {
              state: 'refused',
              refusal: { reason: event.reason, part: event.part } as SearchRefusal,
            });
            break;
          case 'end':
            entry.stop = null;
            this.#set(entry, {
              state: 'ended',
              found: {
                ...now,
                aimed: Math.max(now.aimed, need.upTo),
                tried: Math.max(now.tried, need.upTo),
              },
              dense: entry.view.dense && event.dense,
            });
            break;
        }
        this.#pump();
      },
      () => {
        if (entry.stop !== stop) return;
        entry.stop = null;
        this.#set(entry, { state: 'failed' });
        this.#pump();
      },
    );
    entry.stop = stop;
  }

  #set(entry: Entry, change: Partial<SearchView>) {
    entry.view = { ...entry.view, ...change };
    this.#changed = true;
  }

  #tell() {
    if (!this.#changed) return;
    this.#changed = false;
    this.#view = new Map([...this.#entries].map(([key, entry]) => [key, entry.view]));
    for (const listener of this.#listeners) listener();
  }
}
