import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { rectangleBed } from '@plastic-barrel/core';
import { FillJobRepository } from '@plastic-barrel/db';
import {
  type BarePrinter,
  bareId,
  MOST,
  type SavedSearch,
  type SearchEvent,
} from '@plastic-barrel/fill';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';
import type { ServerTask } from './child-messages.ts';
import type { ChildFault, ChildOptions, FillChild } from './child-process.ts';
import { entriesOf, FillJobs, type FillJobView, type FillRequest } from './fill-jobs.ts';

let t: TestApp;
let repository: FillJobRepository;
let whiskers: string;
let mittens: string;
let tower: string;
let wand: { id: string; version: string };
let mouse: { id: string; version: string };
let dir: string;

interface FakeSearch {
  task: ServerTask;
  on: (event: SearchEvent) => void;
  stopped: boolean;
}

/** A child whose searches say only what a test tells them to. */
class FakeChild {
  readonly searches: FakeSearch[] = [];
  readonly opened: string[] = [];
  readonly bare: BarePrinter[] = [];
  closed = false;
  written: Parameters<FillChild['write']>[0] | null = null;
  readonly #failed: Array<() => void> = [];
  #dead = false;
  readonly options: ChildOptions;

  constructor(options: ChildOptions) {
    this.options = options;
  }

  readonly child: FillChild = {
    openSource: async (versionId) => {
      this.opened.push(versionId);
      return { ok: true, value: { parts: 2 } };
    },
    openSettings: async (versionId) => {
      this.opened.push(versionId);
      return { ok: true, value: null };
    },
    openBare: async (printer) => {
      this.bare.push(printer);
    },
    write: async (request) => {
      this.written = request;
    },
    search: (task, on, failed) => {
      if (this.#dead) {
        queueMicrotask(failed);
        return () => {};
      }
      const search = { task, on, stopped: false };
      this.searches.push(search);
      this.#failed.push(failed);
      return () => {
        search.stopped = true;
      };
    },
    close: () => {
      this.closed = true;
    },
  };

  get last(): FakeSearch {
    return this.searches.at(-1) as FakeSearch;
  }

  finds(...counts: number[]) {
    this.last.on({ kind: 'bed', bed: { width: 200, depth: 200 }, offset: [10, 0] });
    for (const sets of counts) {
      const placements = Array.from({ length: sets }, (_, x) => ({ item: 0, x, y: 0, angle: 0 }));
      this.last.on({ kind: 'layout', sets, placements });
    }
  }

  ends() {
    this.last.on({ kind: 'end', dense: true });
  }

  dies(fault: ChildFault) {
    this.#dead = true;
    this.options.onFault?.(fault, '');
    this.#failed.at(-1)?.();
  }
}

let children: FakeChild[];
let gone: Set<string>;
let jobs: FillJobs;
const child = (index = -1) => children.at(index) as FakeChild;

function open() {
  jobs = new FillJobs({
    jobs: repository,
    projects: {
      project: async (versionId) =>
        gone.has(versionId)
          ? null
          : ({ sha256: versionId, plateIndex: 1 } as Awaited<
              ReturnType<TestApp['versionProjects']['get']>
            >),
    },
    files: {
      stat: async (sha256) => ({ sha256 }) as Awaited<ReturnType<TestApp['files']['stat']>>,
      open: async () => Readable.from([Buffer.from('project')]),
    },
    clock: t.clock,
    dir,
    startChild: (options) => {
      const fake = new FakeChild(options);
      children.push(fake);
      return fake.child;
    },
    onError: () => {},
    saveMs: 5,
  });
  return jobs;
}

beforeAll(async () => {
  t = await createTestApp();
  repository = new FillJobRepository(t.database.db);
  dir = await mkdtemp(join(tmpdir(), 'pb-fill-jobs-'));
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  const model = await t.models.createModel({ vendor: 'Whisker Works', name: 'Cat Tower', bed });
  tower = (await t.models.createProfile({ modelId: model.id, name: 'Cat Tower 0.4' })).id;
  const part = (await t.parts.create('Handle')).id;
  const pla = await t.colours.createProfile({
    name: 'Cat PLA',
    printerProfileId: tower,
    material: 'PLA',
  });
  const plate = async (name: string) => {
    const { id } = await t.plates.create({ name, printerProfileId: tower, requiredTags: [] });
    const version = await t.plates.addVersion(id, {
      yields: { [part]: 1 },
      slots: [{ slot: 0, filamentProfileId: pla.id, grams: 10 }],
    });
    return { id, version: version.id };
  };
  wand = await plate('Cat wand');
  mouse = await plate('Laser mouse');
  whiskers = (await t.accounts.createUser('whiskers', 'hash', [])).id;
  mittens = (await t.accounts.createUser('mittens', 'hash', [])).id;
});

afterAll(async () => {
  await t?.close();
  await rm(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  children = [];
  gone = new Set();
  await sql`delete from fill_jobs`.execute(t.database.db);
  open();
});

afterEach(async () => {
  await jobs.stop();
});

const BED = {
  shape: 'rectangle',
  width: 200,
  depth: 200,
  originX: 0,
  originY: 0,
  maxHeight: 250,
  polygon: rectangleBed(200, 200),
  exclude: [],
};
const asks = (change: Partial<FillRequest> = {}): FillRequest => ({
  groups: [{ items: [{ part: 0, count: 1 }] }],
  counts: [1, 5],
  most: true,
  spacing: 2,
  printers: [{ printerProfileId: tower, versionId: wand.version, bed: BED }],
  ...change,
});
const ask = (user: string, plate = wand, request = asks()) =>
  jobs.ask(user, plate.id, plate.version, request);
const beds = (view: FillJobView, project = 0) =>
  view.projects[project]?.search.beds.map(({ count }) => count);
const states = (view: FillJobView) => view.projects.map(({ search }) => search.state);

/** Waits until a job is as `check` wants it. */
const until = (user: string, id: string, check: (view: FillJobView) => boolean) =>
  vi.waitFor(async () => {
    const view = await jobs.get(user, id);
    if (!check(view)) throw new Error(`the job is ${view.state}, ${states(view)}`);
    return view;
  });
const searching = (user: string, id: string) =>
  until(user, id, (view) => states(view).includes('searching'));

describe('FillJobs', () => {
  it('finds beds for a person and keeps them', async () => {
    const { id } = await ask(whiskers);
    await searching(whiskers, id);
    expect(child().last.task).toMatchObject({ counts: [1, 5], items: [{ part: 0, count: 1 }] });
    child().finds(1, 5, 9);
    expect(beds(await jobs.get(whiskers, id))).toEqual([1, 5, 9]);
    child().ends();
    const ended = await until(whiskers, id, ({ state }) => state === 'ended');
    expect(ended.projects[0]?.search).toMatchObject({ state: 'ended', most: 9 });
    expect(ended.projects[0]?.search.bed?.offset).toEqual([10, 0]);
    expect(child().closed).toBe(true);
    expect(await readdir(dir)).toEqual([]);
    expect(await jobs.latest(whiskers, wand.id)).toEqual(ended);
    await expect(jobs.get(mittens, id)).rejects.toThrow();
  });

  it('works for one person at a time and tells the others how many are before them', async () => {
    const first = await ask(whiskers);
    await searching(whiskers, first.id);
    const second = await ask(mittens, mouse);
    expect(second).toMatchObject({ state: 'waiting', before: 1 });
    child().ends();
    await searching(mittens, second.id);
    expect(children).toHaveLength(2);
    expect((await jobs.get(mittens, second.id)).before).toBe(0);
  });

  it('a change of the running job keeps what was found and the process', async () => {
    const { id } = await ask(whiskers);
    await searching(whiskers, id);
    child().finds(1, 5, 9);
    const changed = await ask(whiskers, wand, asks({ counts: [1, 5, 7] }));
    expect(changed.id).toBe(id);
    expect(beds(changed)).toEqual([1, 5, 9]);
    expect(children).toHaveLength(1);
    expect(child().searches[0]?.stopped).toBe(true);
    expect(child().last.task).toMatchObject({ counts: [7], known: { sets: 9 } });
  });

  it('a change of an ended job looks only for what is missing', async () => {
    const { id } = await ask(whiskers);
    await searching(whiskers, id);
    child().finds(1, 5, 9);
    child().ends();
    await until(whiskers, id, ({ state }) => state === 'ended');
    expect((await ask(whiskers, wand, asks({ counts: [1] }))).state).toBe('ended');
    const more = await ask(whiskers, wand, asks({ counts: [1, 7] }));
    expect(more.state).toBe('waiting');
    await searching(whiskers, id);
    expect(child().last.task).toMatchObject({ counts: [7], upTo: 0, known: { sets: 9 } });
  });

  describe('beds that were found by earlier rules', () => {
    /** An ended job whose beds were found by these rules. */
    async function foundBy(rules?: number) {
      const { id } = await ask(whiskers);
      await searching(whiskers, id);
      child().finds(1, 5, 9);
      child().ends();
      await until(whiskers, id, ({ state }) => state === 'ended');
      const [entry] = entriesOf(wand.version, asks(), rules);
      const { results } = (await repository.get(id)) as { results: object[] };
      await repository.save(id, { results: results.map((one) => ({ ...one, key: entry?.key })) });
      return id;
    }

    it('are not taken again', async () => {
      const id = await foundBy(2);
      expect((await ask(whiskers)).state).toBe('waiting');
      await searching(whiskers, id);
      expect(child().last.task).toMatchObject({ counts: [1, 5], known: null });
    });

    it('are not what "Search more" goes on from', async () => {
      const id = await foundBy(2);
      expect((await jobs.more(whiskers, id)).state).toBe('waiting');
      await searching(whiskers, id);
      expect(child().last.task).toMatchObject({ counts: [1, 5], known: null });
    });

    it('are taken again when the rules are still the same', async () => {
      await foundBy();
      const again = await ask(whiskers);
      expect(again.state).toBe('ended');
      expect(beds(again)).toEqual([1, 5, 9]);
    });
  });

  it('a part that is left out for a while is not searched for anew', async () => {
    const [handle, clip] = [0, 1].map((part) => ({ items: [{ part, count: 1 }] }));
    const of = (groups: unknown[], counts = [1, 5]) =>
      asks({ groups: groups as FillRequest['groups'], counts });
    const { id } = await ask(whiskers, wand, of([handle, clip]));
    await searching(whiskers, id);
    child().finds(1, 5, 9);
    child().ends();
    child().finds(1, 5, 7);

    // While the job runs.
    const without = await ask(whiskers, wand, of([clip]));
    expect(without.projects).toHaveLength(1);
    expect(beds(without)).toEqual([1, 5, 7]);
    const both = await ask(whiskers, wand, of([handle, clip]));
    expect([beds(both, 0), beds(both, 1)]).toEqual([
      [1, 5, 9],
      [1, 5, 7],
    ]);
    expect(states(both)[0]).toBe('ended');
    child().ends();
    await until(whiskers, id, ({ state }) => state === 'ended');

    // Once it has ended, and with nothing asked for in between.
    expect(await ask(whiskers, wand, of([]))).toMatchObject({ state: 'ended', projects: [] });
    const again = await ask(whiskers, wand, of([handle, clip]));
    expect(again.state).toBe('ended');
    expect(beds(again)).toEqual([1, 5, 9]);

    // A count that was added meanwhile is still looked for.
    await ask(whiskers, wand, of([], [1, 6]));
    expect((await ask(whiskers, wand, of([clip], [1, 6]))).state).toBe('waiting');
    await searching(whiskers, id);
    expect(child().last.task).toMatchObject({ counts: [6], upTo: 0, known: { sets: 7 } });
  });

  it('of what is left out it forgets the oldest first', async () => {
    const search: SavedSearch = {
      ...{ state: 'ended', bed: null, refusal: null, dense: true, runs: 1 },
      ...{ beds: [{ count: 1, placements: [] }], most: 1, aimed: MOST, tried: MOST },
    };
    const own = { printerProfileId: tower, versionId: wand.version, group: 0, search };
    const spaced = (spacing: number) => asks({ counts: [1], spacing });
    for (let spacing = 1; spacing <= 32; spacing += 1) {
      await jobs.ask(whiskers, wand.id, wand.version, spaced(spacing), [own]);
    }
    expect((await ask(whiskers, wand, spaced(31))).state).toBe('ended');
    expect((await ask(whiskers, wand, spaced(1))).state).toBe('waiting');
  });

  it('a job for another plate ends the unfinished one', async () => {
    const first = await ask(whiskers);
    await searching(whiskers, first.id);
    child().finds(1, 5);
    const second = await ask(whiskers, mouse);
    const ended = await until(whiskers, first.id, ({ state }) => state === 'ended');
    expect(states(ended)).toEqual(['stopped']);
    expect(beds(ended)).toEqual([1, 5]);
    await searching(whiskers, second.id);
  });

  it('"Enough" ends one search or all, and "Search more" goes on from there', async () => {
    const printers = [
      ...asks().printers,
      { printerProfileId: tower, versionId: mouse.version, bed: BED },
    ];
    const { id } = await ask(whiskers, wand, asks({ printers }));
    await searching(whiskers, id);
    child().finds(1, 5);
    expect(states(await jobs.enough(whiskers, id, 0))).toEqual(['stopped', 'searching']);
    await jobs.enough(whiskers, id);
    await until(whiskers, id, ({ state }) => state === 'ended');
    const again = await jobs.more(whiskers, id, 0);
    expect(states(again)).toEqual(['waiting', 'stopped']);
    await searching(whiskers, id);
    expect(child().last.task).toMatchObject({ known: { sets: 5 } });
    await expect(jobs.more(whiskers, id, 2)).rejects.toThrow();
    await expect(jobs.more(mittens, id)).rejects.toThrow();
  });

  it('a paused job goes on where it was once it is asked for again', async () => {
    const printers = [
      ...asks().printers,
      { printerProfileId: tower, versionId: mouse.version, bed: BED },
    ];
    const { id } = await ask(whiskers, wand, asks({ printers }));
    await searching(whiskers, id);
    child().finds(1, 5);
    await jobs.enough(whiskers, id, 1);
    const paused = await jobs.pause(whiskers, id);
    expect(paused.state).toBe('interrupted');
    expect(child().closed).toBe(true);
    expect(beds(paused)).toEqual([1, 5]);
    expect(await jobs.pause(whiskers, id)).toEqual(paused);
    await expect(jobs.pause(mittens, id)).rejects.toThrow();

    // The one its person stopped stays stopped.
    expect(states(await ask(whiskers, wand, asks({ printers })))).toEqual(['waiting', 'stopped']);
    await searching(whiskers, id);
    expect(child().last.task).toMatchObject({ counts: [], known: { sets: 5 } });
  });

  it('other names of the parts change nothing else', async () => {
    const { id } = await ask(whiskers);
    await searching(whiskers, id);
    child().finds(1, 5);
    const names = ['Paw clip', 'Grip'];
    const running = await ask(whiskers, wand, asks({ names }));
    expect(running).toMatchObject({ id, state: 'running', request: { names } });
    expect(child().searches).toHaveLength(1);
    expect(child().last.stopped).toBe(false);

    // A job that rests goes on resting, and its person's job for another plate goes on.
    await jobs.pause(whiskers, id);
    const other = await ask(whiskers, mouse);
    await searching(whiskers, other.id);
    const resting = await ask(whiskers, wand, asks({ names: ['Claw clip', 'Grip'] }));
    expect(resting).toMatchObject({
      state: 'interrupted',
      request: { names: ['Claw clip', 'Grip'] },
    });
    expect(beds(resting)).toEqual([1, 5]);
    expect((await jobs.get(whiskers, other.id)).state).toBe('running');
    expect(await jobs.latest(whiskers, wand.id)).toEqual(resting);
    const { done } = await jobs.write(whiskers, id, 0, {
      name: 'Claw clip',
      printer: 'Cat Tower 0.4',
      counts: [5],
      as: 'copies',
    });
    expect(child().written).toMatchObject({ parts: [0], names: ['Claw clip'] });
    await done();
  });

  it('a paused job that waited leaves the queue', async () => {
    await searching(whiskers, (await ask(whiskers)).id);
    const { id } = await ask(mittens);
    expect(await jobs.pause(mittens, id)).toMatchObject({ state: 'interrupted', before: 0 });
    child().ends();
    await until(whiskers, (await jobs.latest(whiskers, wand.id))?.id as string, (view) => {
      return view.state === 'ended';
    });
    expect(children).toHaveLength(1);
  });

  it('goes on from what was found elsewhere', async () => {
    const search = {
      state: 'waiting' as const,
      bed: { bed: { width: 200, depth: 200 }, offset: [10, 0] as const },
      refusal: null,
      dense: true,
      beds: [5, 7].map((count) => ({
        count,
        placements: Array.from({ length: count }, (_, x) => ({ item: 0, x, y: 0, angle: 0 })),
      })),
      most: 7,
      aimed: 0,
      tried: 0,
      runs: 1,
    };
    const found = { printerProfileId: tower, versionId: wand.version, group: 0, search };
    const { id } = await jobs.ask(whiskers, wand.id, wand.version, asks(), [found]);
    await searching(whiskers, id);
    expect(child().last.task).toMatchObject({ counts: [1], known: { sets: 7 } });
    const ended = { ...search, state: 'ended' as const, aimed: 1000, tried: 1000 };
    const over = await jobs.ask(mittens, wand.id, wand.version, asks({ counts: [5] }), [
      { ...found, search: ended },
    ]);
    expect(over.state).toBe('ended');
    expect(beds(over)).toEqual([5, 7]);
  });

  it('stopping a job that waits takes it out of the queue', async () => {
    await searching(whiskers, (await ask(whiskers)).id);
    const { id } = await ask(mittens);
    expect(await jobs.enough(mittens, id)).toMatchObject({ state: 'ended', before: 0 });
  });

  it('a process that dies fails the job, keeps its beds and lets the next one run', async () => {
    const { id } = await ask(whiskers);
    await searching(whiskers, id);
    const next = await ask(mittens);
    child().finds(1, 5);
    child().dies('memory');
    const failed = await until(whiskers, id, ({ state }) => state === 'failed');
    expect(failed).toMatchObject({ problem: 'memory' });
    expect(states(failed)).toEqual(['failed']);
    expect(beds(failed)).toEqual([1, 5]);
    await searching(mittens, next.id);
    child().ends();
    expect(await jobs.more(whiskers, id)).toMatchObject({ problem: null });
    await searching(whiskers, id);
    expect(child().last.task).toMatchObject({ counts: [], known: { sets: 5 } });
  });

  it('a stop of the server interrupts the job, and it goes on when asked', async () => {
    const { id } = await ask(whiskers);
    await searching(whiskers, id);
    const waits = await ask(mittens);
    child().finds(1, 5);
    await jobs.stop();
    expect(child().closed).toBe(true);

    open();
    await jobs.start();
    expect(await jobs.get(whiskers, id)).toMatchObject({ state: 'interrupted' });
    expect(beds(await jobs.get(whiskers, id))).toEqual([1, 5]);
    // The one that waited has its turn without being asked again.
    await searching(mittens, waits.id);
    child().ends();
    expect(states(await jobs.more(whiskers, id))).toEqual(['waiting']);
    await searching(whiskers, id);
    expect(child().last.task).toMatchObject({ counts: [], known: { sets: 5 } });
  });

  it('a job that ran when the server was killed is interrupted too', async () => {
    const { id } = await ask(whiskers);
    await searching(whiskers, id);
    child().finds(1);
    await vi.waitFor(async () => {
      const row = await repository.get(id);
      expect(row?.results).toMatchObject([{ search: { most: 1 } }]);
    });
    const killed = jobs;
    open();
    await jobs.start();
    expect(await jobs.get(whiskers, id)).toMatchObject({ state: 'interrupted' });
    expect(beds(await jobs.get(whiskers, id))).toEqual([1]);
    await killed.stop();
  });

  it('only the printer whose file lost its project fails', async () => {
    gone.add(mouse.version);
    const printers = [
      { printerProfileId: tower, versionId: mouse.version, bed: BED },
      ...asks().printers,
    ];
    const { id } = await ask(whiskers, wand, asks({ printers }));
    await searching(whiskers, id);
    child().finds(1, 5);
    child().ends();
    const ended = await until(whiskers, id, ({ state }) => state === 'ended');
    expect(ended.projects.map(({ problem }) => problem)).toEqual(['gone', null]);
    // Another file for it starts only that one.
    gone.clear();
    await jobs.more(whiskers, id, 0);
    await searching(whiskers, id);
    expect(child().last.task.versionId).toBe(mouse.version);
  });

  it('fills the bed of a printer without settings, and writes it without them', async () => {
    const printer = { printerProfileId: tower, versionId: null, bed: BED, nozzles: [0.4] };
    const { id } = await ask(whiskers, wand, asks({ printers: [printer] }));
    await searching(whiskers, id);
    expect(child().bare).toEqual([{ bed: BED, nozzles: [0.4] }]);
    expect(child().last.task.versionId).toBe(bareId({ bed: BED, nozzles: [0.4] }));
    child().finds(1, 5);
    // The bed changed meanwhile, so what was found on the old one is not taken.
    const small = { ...BED, polygon: rectangleBed(150, 150), width: 150, depth: 150 };
    const changed = await ask(
      whiskers,
      wand,
      asks({ printers: [{ ...printer, bed: small }], most: false }),
    );
    expect(beds(changed)).toEqual([]);
    await vi.waitFor(() => expect(child().bare).toHaveLength(2));
    await vi.waitFor(() => expect(child().last.task.farmBed).toEqual(small));
    child().finds(1, 5);
    child().ends();
    const ended = await until(whiskers, id, ({ state }) => state === 'ended');
    expect(ended.projects[0]).toMatchObject({ versionId: null, problem: null });
    const asked = { name: 'Bracket', printer: 'Cat Tower 0.4', counts: [5], as: 'copies' as const };
    await (await jobs.write(whiskers, id, 0, asked)).done();
    expect(child().bare).toEqual([{ bed: small, nozzles: [0.4] }]);
    expect(child().written?.versionId).toBe(bareId({ bed: small, nozzles: [0.4] }));
  });

  it('a source without its project, or a part it has not, fails the job', async () => {
    gone.add(wand.version);
    const { id } = await ask(whiskers);
    expect(await until(whiskers, id, ({ state }) => state === 'failed')).toMatchObject({
      problem: 'gone',
    });
    const other = await ask(
      whiskers,
      mouse,
      asks({ groups: [{ items: [{ part: 2, count: 1 }] }] }),
    );
    expect(await until(whiskers, other.id, ({ state }) => state === 'failed')).toMatchObject({
      problem: 'parts',
    });
  });

  it('writes a project with the asked beds while another search runs', async () => {
    const { id } = await ask(whiskers);
    await searching(whiskers, id);
    child().finds(1, 5, 9);
    const { done } = await jobs.write(whiskers, id, 0, {
      name: 'Cat wand 2',
      printer: 'Cat Tower 0.4',
      counts: [5, 9],
      as: 'instances',
    });
    expect(children).toHaveLength(2);
    expect(child().written).toMatchObject({
      versionId: wand.version,
      parts: [0],
      as: 'instances',
      offset: [10, 0],
      beds: [{ name: 'Cat wand 2 ×5 – Cat Tower 0.4' }, { name: 'Cat wand 2 ×9 – Cat Tower 0.4' }],
    });
    expect([child(0).closed, child(1).closed]).toEqual([false, true]);
    await done();
    const wrong = { name: 'Cat wand', printer: '', counts: [6], as: 'copies' as const };
    await expect(jobs.write(whiskers, id, 0, wrong)).rejects.toThrow('no bed with 6');
    await expect(jobs.write(mittens, id, 0, wrong)).rejects.toThrow();
  });

  it('forgets a job a week after it ended', async () => {
    const { id } = await ask(whiskers, wand, asks({ counts: [], most: false }));
    expect((await jobs.get(whiskers, id)).state).toBe('ended');
    t.clock.advance(8 * 24 * 3600_000);
    open();
    await jobs.start();
    await expect(jobs.get(whiskers, id)).rejects.toThrow();
  });
});
