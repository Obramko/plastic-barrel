import type { Bed, Placement, Point } from 'platenest';
import { bedsOf, type Found, MOST, missing, NOTHING, type Wanted } from './found.ts';
import type { SearchEvent, SearchRefusal, SearchTask } from './layouts.ts';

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

/** Starts a search; `failed` when it broke off. What it gives back ends it at once. */
export type StartSearch<For = SearchFor> = (
  task: For & Omit<SearchTask, keyof SearchFor>,
  on: (event: SearchEvent) => void,
  failed: () => void,
) => () => void;

/** A search as it is kept while nothing runs it, with the wanted beds and the largest. */
export interface SavedSearch extends Omit<SearchView, 'found'> {
  beds: Array<{ count: number; placements: readonly Placement[] }>;
  most: number;
  aimed: number;
  tried: number;
  runs: number;
}

/** A search kept elsewhere, to go on with for these beds; one a person stopped stays stopped. */
export function resumed(search: SavedSearch, wanted: Wanted): SavedSearch {
  const { beds, most, aimed, tried } = search;
  const found = {
    beds: new Map(beds.map((bed) => [bed.count, bed.placements])),
    most,
    aimed,
    tried,
  };
  const goesOn = search.state !== 'refused' && missing(found, wanted) !== null;
  return { ...search, state: goesOn ? 'waiting' : search.state };
}

interface Entry<For> {
  for: For;
  wanted: Wanted;
  view: SearchView;
  /** How many searches were started, which makes each try other layouts. */
  runs: number;
  stop: (() => void) | null;
}

/** Each search takes a seed of this many numbers for itself. */
const SEEDS = 1000;

/**
 * The searches of one page, one for each printer and project, a few at a time. A change of the
 * wanted counts goes on from what was found; a search is only started for what is still missing.
 * With a limit of 0 none is started: the changes are only written down for whoever runs them.
 */
export class Searches<For = SearchFor> {
  readonly #start: StartSearch<For>;
  readonly #limit: number;
  readonly #entries = new Map<string, Entry<For>>();
  /** Those nobody wants now, such as of a part that was left out; they go on when wanted again. */
  readonly #left = new Map<string, Entry<For>>();
  readonly #listeners = new Set<() => void>();
  #view: ReadonlyMap<string, SearchView> = new Map();
  #changed = false;

  constructor(start: StartSearch<For>, limit: number) {
    this.#start = start;
    this.#limit = limit;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly view = (): ReadonlyMap<string, SearchView> => this.#view;

  /**
   * Makes the running searches the wanted ones, by key. A new one goes on from a saved one or from
   * where it was when it was last wanted, whichever got further.
   */
  update(
    wants: ReadonlyMap<string, { for: For; wanted: Wanted; saved?: SavedSearch | undefined }>,
  ): void {
    for (const [key, entry] of this.#entries) {
      if (wants.has(key)) continue;
      entry.stop?.();
      entry.stop = null;
      if (entry.view.state === 'searching') this.#set(entry, { state: 'waiting' });
      this.#entries.delete(key);
      this.#left.set(key, entry);
      this.#changed = true;
    }
    for (const [key, { for: what, wanted, saved }] of wants) {
      const left = this.#left.get(key);
      this.#left.delete(key);
      if (left !== undefined && (saved === undefined || isFurther(left.view.found, saved))) {
        this.#entries.set(key, left);
        this.#changed = true;
      }
      const entry = this.#entries.get(key);
      if (entry === undefined) {
        const view = saved === undefined ? fresh(wanted) : viewOf(saved);
        this.#entries.set(key, { for: what, wanted, view, runs: saved?.runs ?? 0, stop: null });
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

  /** What a search found, to go on from it later; undefined for one nobody wants. */
  saved(key: string): SavedSearch | undefined {
    const entry = this.#entries.get(key);
    if (entry === undefined) return undefined;
    const { found, ...view } = entry.view;
    const { beds, ...numbers } = found;
    return {
      ...view,
      ...numbers,
      beds: bedsOf(found, { ...entry.wanted, most: true }).map((count) => ({
        count,
        placements: beds.get(count) ?? [],
      })),
      runs: entry.runs,
    };
  }

  close(): void {
    for (const entry of this.#entries.values()) entry.stop?.();
    this.#entries.clear();
    this.#left.clear();
  }

  #again(entry: Entry<For>) {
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

  #run(entry: Entry<For>) {
    const { found } = entry.view;
    const need = missing(found, entry.wanted);
    if (need === null) {
      this.#set(entry, { state: 'ended' });
      return;
    }
    const placements = found.beds.get(found.most);
    entry.runs += 1;
    this.#set(entry, { state: 'searching' });
    const task = {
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

  #set(entry: Entry<For>, change: Partial<SearchView>) {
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

type Progress = Pick<Found, 'most' | 'aimed' | 'tried'>;

const isFurther = (one: Progress, other: Progress): boolean =>
  (one.most - other.most || one.aimed - other.aimed || one.tried - other.tried) > 0;

function fresh(wanted: Wanted): SearchView {
  const state = missing(NOTHING, wanted) === null ? 'ended' : 'waiting';
  return { state, found: NOTHING, bed: null, refusal: null, dense: true };
}

/** A search that was running when it was saved waits for its turn again. */
function viewOf({ beds, most, aimed, tried, runs: _, ...view }: SavedSearch): SearchView {
  return {
    ...view,
    state: view.state === 'searching' ? 'waiting' : view.state,
    found: {
      beds: new Map(beds.map(({ count, placements }) => [count, placements])),
      most,
      aimed,
      tried,
    },
  };
}
