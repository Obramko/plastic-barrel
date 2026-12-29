import { describe, expect, it, vi } from 'vitest';
import { type Found, leftOut, MOST, type Wanted } from './found.ts';
import type { SearchEvent, SearchTask } from './layouts.ts';
import { type SavedSearch, Searches, type SearchFor } from './searches.ts';

const FOR: SearchFor = { settings: {}, farmBed: null, items: [], spacing: 2 };

function start(limit = 2) {
  const tasks: Array<{
    task: SearchTask;
    on: (event: SearchEvent) => void;
    failed: () => void;
    ended: boolean;
  }> = [];
  const searches = new Searches((task, on, failed) => {
    const entry = { task, on, failed, ended: false };
    tasks.push(entry);
    return () => {
      entry.ended = true;
    };
  }, limit);
  const last = () => tasks.at(-1) as (typeof tasks)[number];
  const finds = (...counts: number[]) => {
    for (const sets of counts) last().on({ kind: 'layout', sets, placements: [] });
  };
  return { searches, tasks, last, finds };
}

const wants = (counts: number[], most = true) =>
  new Map([['tower', { for: FOR, wanted: { counts, most } }]]);

describe('Searches', () => {
  it('starts a search and keeps what it finds', () => {
    const { searches, last, finds } = start();
    const changed = vi.fn();
    searches.subscribe(changed);
    searches.update(wants([1, 5]));
    expect(last().task).toMatchObject({ counts: [1, 5], upTo: MOST, known: null });
    finds(1, 5, 9);
    expect(searches.view().get('tower')).toMatchObject({ state: 'searching', found: { most: 9 } });
    last().on({ kind: 'end', dense: true });
    expect(searches.view().get('tower')).toMatchObject({
      state: 'ended',
      found: { most: 9, aimed: MOST },
    });
    expect(changed).toHaveBeenCalled();
  });

  it('runs no more than the limit at once and starts the next when one ends', () => {
    const { searches, tasks } = start(1);
    const wanted = { counts: [1], most: true };
    searches.update(
      new Map([
        ['tower', { for: FOR, wanted }],
        ['mittens', { for: FOR, wanted }],
      ]),
    );
    expect(tasks).toHaveLength(1);
    expect(searches.view().get('mittens')?.state).toBe('waiting');
    tasks[0]?.on({ kind: 'end', dense: true });
    expect(tasks).toHaveLength(2);
    expect(searches.view().get('mittens')?.state).toBe('searching');
  });

  it('a count added later goes on from the layouts already found', () => {
    const { searches, tasks, last, finds } = start();
    searches.update(wants([1]));
    finds(1, 9);
    searches.update(wants([1, 7]));
    expect(tasks[0]?.ended).toBe(true);
    expect(last().task).toMatchObject({ counts: [7], upTo: MOST, known: { sets: 9 } });
    finds(7);
    last().on({ kind: 'end', dense: true });
    // Nothing is missing: the search is not started again.
    searches.update(wants([1, 7, 20]));
    expect(tasks).toHaveLength(2);
  });

  it('a search nobody wants any more is ended, and goes on once it is wanted again', () => {
    const { searches, tasks, last, finds } = start();
    searches.update(wants([1]));
    finds(1, 9);
    searches.update(new Map());
    expect(tasks[0]?.ended).toBe(true);
    expect(searches.view().size).toBe(0);
    searches.update(wants([1]));
    expect(last().task).toMatchObject({ counts: [], upTo: MOST, known: { sets: 9 } });
    last().on({ kind: 'end', dense: true });

    searches.update(new Map());
    searches.update(wants([1]));
    expect(tasks).toHaveLength(2);
    expect(searches.view().get('tower')).toMatchObject({ state: 'ended', found: { most: 9 } });
    searches.update(new Map());
    searches.update(wants([1, 7]));
    expect(last().task).toMatchObject({ counts: [7], upTo: 0 });
  });

  it('takes the further of what it had and what was saved elsewhere', () => {
    const { searches, finds } = start();
    searches.update(wants([1]));
    finds(1, 9);
    const saved = searches.saved('tower') as SavedSearch;
    searches.update(new Map());
    const from = (most: number) => {
      const want = { for: FOR, wanted: { counts: [1], most: true }, saved: { ...saved, most } };
      searches.update(new Map([['tower', want]]));
      const found = searches.view().get('tower')?.found.most;
      searches.update(new Map());
      return found;
    };
    expect([from(5), from(12)]).toEqual([9, 12]);
  });

  it('"Enough" keeps the layouts and "Search more" tries others from there', () => {
    const { searches, tasks, last, finds } = start();
    searches.update(wants([1]));
    finds(1, 14);
    searches.enough('tower');
    expect(tasks[0]?.ended).toBe(true);
    expect(searches.view().get('tower')).toMatchObject({ state: 'stopped', found: { most: 14 } });
    const seed = last().task.seed;
    searches.more('tower');
    expect(last().task).toMatchObject({ counts: [], upTo: MOST, known: { sets: 14 } });
    expect(last().task.seed).not.toBe(seed);
  });

  it('after "Enough" a larger count was not looked for to the end, also once a smaller one is added', () => {
    const { searches, last, finds } = start();
    const wanted = { counts: [1, 20], most: true };
    searches.update(wants([1, 20]));
    finds(1, 14);
    searches.enough('tower');
    const found = () => searches.view().get('tower')?.found as Found;
    expect(leftOut(found(), wanted)).toEqual({ tooMany: [], unfinished: [20] });
    searches.update(wants([1, 7, 20]));
    finds(7);
    last().on({ kind: 'end', dense: true });
    expect(leftOut(found(), wanted)).toEqual({ tooMany: [], unfinished: [20] });
    searches.more('tower');
    last().on({ kind: 'end', dense: true });
    expect(leftOut(found(), wanted)).toEqual({ tooMany: [20], unfinished: [] });
  });

  it('keeps why a printer was refused and starts nothing for it again', () => {
    const { searches, tasks, last } = start();
    searches.update(wants([1]));
    last().on({ kind: 'refused', reason: 'too_large', part: 0 });
    expect(searches.view().get('tower')).toMatchObject({
      state: 'refused',
      refusal: { reason: 'too_large', part: 0 },
    });
    searches.update(wants([1, 2]));
    expect(tasks).toHaveLength(1);
  });

  it('a search that broke off keeps what it found and can go on', () => {
    const { searches, last, finds } = start();
    searches.update(wants([1]));
    finds(1);
    last().failed();
    expect(searches.view().get('tower')).toMatchObject({ state: 'failed', found: { most: 1 } });
    searches.more('tower');
    expect(searches.view().get('tower')?.state).toBe('searching');
  });

  it('a search that broke off is over once every wanted count has a bed', () => {
    const { searches, tasks, last, finds } = start();
    searches.update(wants([1, 5], false));
    finds(1);
    last().failed();
    searches.update(wants([1], false));
    expect(searches.view().get('tower')?.state).toBe('ended');
    searches.update(wants([1, 5], false));
    expect(searches.view().get('tower')?.state).toBe('searching');
    // It breaks off again right after the last bed it was for.
    finds(5);
    last().failed();
    searches.more('tower');
    expect(searches.view().get('tower')?.state).toBe('ended');
    expect(tasks).toHaveLength(2);
  });

  it('tells nobody when an update changes nothing', () => {
    const { searches } = start();
    searches.update(wants([1]));
    const changed = vi.fn();
    searches.subscribe(changed);
    searches.update(wants([1]));
    expect(changed).not.toHaveBeenCalled();
  });

  it('goes on from a saved search with other layouts', () => {
    const { searches, last, finds } = start();
    searches.update(wants([1, 5]));
    finds(1, 2, 5, 9);
    const saved = searches.saved('tower');
    expect(saved).toMatchObject({ state: 'searching', most: 9, runs: 1 });
    expect(saved?.beds.map(({ count }) => count)).toEqual([1, 5, 9]);

    const seed = last().task.seed;
    const again = start();
    const [key, want] = [...wants([1, 5])][0] as [string, { for: SearchFor; wanted: Wanted }];
    again.searches.update(new Map([[key, { ...want, saved }]]));
    expect(again.last().task).toMatchObject({ counts: [], upTo: MOST, known: { sets: 9 } });
    expect(again.last().task.seed).not.toBe(seed);
  });

  it('starts nothing for a saved search that ended', () => {
    const { searches, last } = start();
    searches.update(wants([1]));
    last().on({ kind: 'end', dense: true });
    const saved = searches.saved('tower');
    const again = start();
    again.searches.update(new Map([...wants([1])].map(([key, want]) => [key, { ...want, saved }])));
    expect(again.tasks).toHaveLength(0);
    expect(again.searches.saved('tower')).toEqual(saved);
  });

  it('without a limit it only writes changes down', () => {
    const { searches, tasks } = start(0);
    searches.update(wants([1]));
    expect(searches.view().get('tower')?.state).toBe('waiting');
    searches.enough('tower');
    expect(searches.view().get('tower')?.state).toBe('stopped');
    searches.more('tower');
    expect(searches.view().get('tower')?.state).toBe('waiting');
    expect(tasks).toHaveLength(0);
  });

  it('closing ends everything', () => {
    const { searches, tasks } = start();
    searches.update(wants([1]));
    searches.close();
    expect(tasks[0]?.ended).toBe(true);
  });
});
