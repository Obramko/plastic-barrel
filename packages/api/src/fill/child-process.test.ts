import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { getPriority, tmpdir } from 'node:os';
import { join } from 'node:path';
import { rectangleBed } from '@plastic-barrel/core';
import { bareId, type FarmBed, type SearchEvent } from '@plastic-barrel/fill';
import { box, save } from '@plastic-barrel/fill/testing';
import { openProject } from 'platenest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ChildOptions, type FillChild, startFillChild } from './child-process.ts';

let dir: string;
let source: string;
const started: FillChild[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'pb-fill-'));
  source = join(dir, 'source.3mf');
  await writeFile(source, save({ meshes: { bracket: box(40, 20) } }));
});

afterEach(async () => {
  for (const child of started.splice(0)) child.close();
  await rm(dir, { recursive: true, force: true });
});

function start(options: ChildOptions = {}) {
  const child = startFillChild(options);
  started.push(child);
  return child;
}

const TASK = {
  versionId: 'v1',
  farmBed: null as FarmBed | null,
  items: [{ part: 0, count: 1 }],
  spacing: 2,
  counts: [1, 5],
  upTo: 0,
  known: null,
  seed: 1,
};

/** Everything a search says until it is over. */
function run(child: FillChild, change: Partial<typeof TASK> = {}) {
  return new Promise<SearchEvent[]>((resolve, reject) => {
    const events: SearchEvent[] = [];
    child.search(
      { ...TASK, ...change },
      (event) => {
        events.push(event);
        if (event.kind === 'end' || event.kind === 'refused') resolve(events);
      },
      () => reject(new Error('the search broke off')),
    );
  });
}

describe('the process that fills beds', { timeout: 60_000 }, () => {
  it('lays out a part at the lowest priority and writes the project', async () => {
    const child = start();
    expect(await child.openSource('v1', source, 1)).toEqual({ ok: true, value: { parts: 1 } });
    expect(getPriority(child.pid)).toBe(19);
    const events = await run(child);
    const five = events.find((event) => event.kind === 'layout' && event.sets === 5);
    if (five?.kind !== 'layout') throw new Error('no bed with five');
    expect(five.placements).toHaveLength(5);

    const path = join(dir, 'filled.3mf');
    await child.write(
      {
        file: '',
        versionId: 'v1',
        parts: [0],
        as: 'copies',
        offset: [0, 0],
        beds: [{ name: 'Bracket ×5', placements: five.placements }],
      },
      path,
    );
    const { plates } = openProject(await readFile(path));
    expect(plates.map(({ parts }) => parts.map(({ copies }) => copies))).toEqual([[5]]);
  });

  it('runs the denser search', async () => {
    const child = start();
    await child.openSource('v1', source, 1);
    const events = await run(child, { counts: [], upTo: 2 });
    expect(events.at(-1)).toEqual({ kind: 'end', dense: true });
  });

  it('takes the settings of another version', async () => {
    const small = join(dir, 'small.3mf');
    const settings = { printable_area: ['0x0', '30x0', '30x30', '0x30'] };
    await writeFile(small, save({ meshes: { mouse: box(5, 5) }, settings }));
    const child = start();
    await child.openSource('v1', source, 1);
    expect(await child.openSettings('v2', small, 1)).toEqual({ ok: true, value: null });
    const events = await run(child, { versionId: 'v2' });
    expect(events.at(-1)).toMatchObject({ kind: 'refused', reason: 'too_large' });
  });

  it('lays out for a printer without settings', async () => {
    const bed = {
      shape: 'rectangle',
      width: 60,
      depth: 60,
      originX: 0,
      originY: 0,
      maxHeight: 250,
      polygon: rectangleBed(60, 60),
      exclude: [],
    };
    const child = start();
    await child.openSource('v1', source, 1);
    const printer = { bed, nozzles: [0.4] };
    await child.openBare(printer);
    const events = await run(child, { versionId: bareId(printer), farmBed: bed, counts: [1, 50] });
    const sets = events.flatMap((event) => (event.kind === 'layout' ? [event.sets] : []));
    expect(sets).toContain(1);
    expect(sets).not.toContain(50);
  });

  it('says what is wrong with a project', async () => {
    const child = start();
    expect(await child.openSource('v1', source, 7)).toEqual({ ok: false, problem: 'plate' });
    await writeFile(source, 'not a zip');
    expect(await child.openSource('v1', source, 1)).toEqual({ ok: false, problem: 'not_3mf' });
  });

  it('ends a search that is stopped and takes the next one', async () => {
    const child = start();
    await child.openSource('v1', source, 1);
    const on = vi.fn();
    const stop = await new Promise<() => void>((resolve) => {
      const end = child.search(
        { ...TASK, counts: [], upTo: 1000 },
        (event) => {
          on(event);
          if (event.kind === 'layout') resolve(end);
        },
        () => {},
      );
    });
    stop();
    const said = on.mock.calls.length;
    await run(child);
    expect(on).toHaveBeenCalledTimes(said);
  });

  it('is ended when it takes too much memory, and says so before its calls fail', async () => {
    const order: string[] = [];
    const child = start({ maxMiB: 20, checkMs: 20, onFault: (fault) => order.push(fault) });
    await child.openSource('v1', source, 1).catch((error) => order.push(error.fault));
    expect(order).toEqual(['memory', 'memory']);
    await expect(run(child)).rejects.toThrow('broke off');
  });

  it('is ended when it says nothing for too long', async () => {
    const onFault = vi.fn();
    const child = start({ silentMs: 1, checkMs: 5, onFault });
    await expect(child.openSource('v1', source, 1)).rejects.toMatchObject({ fault: 'silent' });
    expect(onFault).toHaveBeenCalledWith('silent', expect.any(String));
  });

  it('fails what was asked of it when it dies', async () => {
    const child = start();
    await child.openSource('v1', source, 1);
    const search = run(child, { counts: [], upTo: 1000 });
    process.kill(child.pid as number, 'SIGKILL');
    await expect(search).rejects.toThrow('broke off');
    await expect(child.openSettings('v2', source, 1)).rejects.toMatchObject({ fault: 'died' });
  });
});
