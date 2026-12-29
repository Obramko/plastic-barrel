import { FakeClock } from '@plastic-barrel/core';
import { archiveOf, layouts, Projects } from '@plastic-barrel/fill';
import { box, SETTINGS, save } from '@plastic-barrel/fill/testing';
import { createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { unzipSync } from 'fflate';
import { openProject } from 'platenest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import {
  fakeFetch,
  me,
  PRODUCTION_VIEWS,
  printerModel,
  printerProfile,
  rectangle,
  TEST_NOW,
} from '../../test/fixtures.ts';
import type { Engine } from './engine.ts';
import type { FillAnswer, FillAsk, FillJob } from './job.ts';

/** Holds the searches between two layouts while a test looks at the page. */
let paused = false;
/** Holds them by itself once a bed with this many is found. */
let pauseAt: number | null = null;

// The work of the workers, done here a step at a time; without the denser search.
vi.mock('./engine.ts', () => ({
  createEngine: (): Engine => {
    const projects = new Projects();
    return {
      openSource: async (...args) => projects.openSource(...args),
      openSettings: async (...args) => projects.openSettings(...args),
      openBare: async (printer) => projects.openBare(printer),
      write: async (requests) => {
        const files = projects.write(requests);
        return { files, archive: files.length > 1 ? archiveOf(files) : null };
      },
      archive: async (files) => archiveOf(files),
      search: (task, on) => {
        const events = layouts(task, null, () => performance.now());
        const timer = setInterval(() => {
          if (paused) return;
          const next = events.next();
          if (next.done === true) return clearInterval(timer);
          on(next.value);
          if (next.value.kind === 'layout' && next.value.sets === pauseAt) paused = true;
        }, 1);
        return () => clearInterval(timer);
      },
      close: () => {},
    };
  },
}));

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const id = (end: string) => `00000000-0000-4000-8000-0000000${end}`;
const TOWER = printerProfile({ id: id('000e1'), name: 'Cat Tower 0.4' });
const MITTENS = printerProfile({ id: id('000e2'), name: 'Mittens 180', modelId: id('000b2') });
const EMPTY = printerProfile({ id: id('000e3'), name: 'Whiskers 300', modelId: id('000b3') });
const COPY = printerProfile({ id: id('000e4'), name: 'Cat Tower copy', mode: 'copy' });
let profiles: Array<typeof TOWER>;

function plate(
  end: string,
  name: string,
  profileId: string,
  project: { plate: number | null; checked: boolean } | null = { plate: 1, checked: true },
) {
  const version = {
    id: id(`f${end}`),
    number: 3,
    createdAt: '2026-10-20T10:00:00Z',
    durationS: 1800,
    historyS: null,
    bedTempC: 60,
    repeats: null,
    yields: {},
    slots: [],
    roles: [],
    hasFile: true,
    filesDeletedAt: null,
    sentByName: null,
    thumbnailUrl: null,
    pauseChanges: [],
    unmapped: [],
    project,
  };
  return {
    id: id(`c${end}`),
    name,
    printerProfileId: profileId,
    requiredTags: [],
    service: false,
    archived: false,
    clearsItself: false,
    versions: [version],
    currentVersionId: version.id,
    lastPrintedAt: null,
    waitsForFile: false,
  };
}

const BRACKET_ID = id('000a3');
/** Named by hand, with its own printer and count. */
const BRACKET = plate('0001', 'Bracket x1 – Cat Tower 0.4, PLA', TOWER.id);
Object.assign(BRACKET.versions[0] as object, { yields: { [BRACKET_ID]: 1 } });
const MOUSE = plate('0002', 'Laser mouse', MITTENS.id);
const bed = (size: number) => ({
  printable_area: ['0x0', `${size}x0`, `${size}x${size}`, `0x${size}`],
});

const bracket = save({
  meshes: { 'Bracket.stl': box(60, 60) },
  plates: [{ name: 'Toys', holds: [[100, 0]] }],
});
/** A handle and three clips. */
const wand = save({
  meshes: { Handle: box(100, 20), Clip: box(20, 20) },
  objects: [
    { id: 100, file: 'Handle' },
    { id: 101, file: 'Clip' },
    { id: 102, file: 'Clip' },
    { id: 103, file: 'Clip' },
  ],
});

const catalogPart = (end: string, name: string) => ({
  id: id(end),
  name,
  archived: false,
  imageId: null,
  roles: [],
  mergedNames: [],
});
const CLIP = catalogPart('000a1', 'Feather clip');
const HANDLE = catalogPart('000a2', 'Wand handle');
const PARTS = [CLIP, HANDLE, { ...CLIP, id: BRACKET_ID, name: 'Bracket' }];
/** The parts the objects of a version were confirmed as. */
let confirmed: Array<{ name: string; partId: string | null }>;
/** A plate whose version gives these parts. */
function giving(of: typeof BRACKET, yields: Record<string, number>, createdAt?: string) {
  const [version] = of.versions as [(typeof of.versions)[number]];
  const given = { ...version, yields, createdAt: createdAt ?? version.createdAt };
  return { ...of, versions: [given] } as typeof BRACKET;
}

interface FillBody {
  versionId: string;
  projects: Array<{
    name: string;
    printerProfileId: string;
    objects: Array<{ name: string; count: number; renamedTo?: string }>;
    counts: number[];
  }>;
}

/** What the page asked the farm for plates with. */
let asked: FillBody[];
/** The farm's answer to it; null for a refusal. */
let answer: ((body: FillBody) => object) | null;
/** The projects the page gave the farm, with the beds each was for. */
let kept: Array<{ beds: string[]; bytes: Uint8Array }>;
/** Why the farm does not keep a project; null when it does. */
let keepsNot: string | null;
/** What a plate waits for, as the farm says; null for one that waits for nothing. */
let waitsFor: object | null;
/** The rights to make plates, for the person on the page. */
const MAKER = ['catalog.manage', 'files.confirm'];
let rights: string[];

/** The farm's side of the searches on the server; its job changes only when a test says so. */
let farm: FillAnswer & {
  calls: Array<[string, unknown]>;
  refuses: boolean;
  /** Its answer to the same search with other names; without it every request starts a new one. */
  renames?: FillJob;
};

/** A job as the server answers one just asked for, its searches as `found` says. */
function jobOf(ask: FillAsk, found: Partial<FillJob['projects'][number]> = {}): FillJob {
  const { versionId, printers, groups, found: brought = [], ...rest } = ask;
  return {
    id: id('000f1'),
    plateId: BRACKET.id,
    versionId,
    state: 'running',
    problem: null,
    before: 0,
    request: { groups, printers, ...rest },
    projects: printers.flatMap((printer) =>
      groups.map((_, group) => ({
        ...printer,
        group,
        state: 'waiting' as const,
        problem: null,
        refusal: null,
        bed: { width: 200, depth: 200, allowed: [], excluded: [], offset: [0, 0] },
        dense: true,
        most: 0,
        aimed: 0,
        tried: 0,
        beds: [],
        ...found,
        ...brought.find((each) => each.versionId === printer.versionId && each.group === group),
      })),
    ),
  };
}

const row = (count: number) => ({
  count,
  placements: Array.from({ length: count }, (_, at) => ({ item: 0, x: at * 20, y: 0, angle: 0 })),
});
const ENDED = {
  state: 'ended' as const,
  most: 9,
  aimed: 1000,
  tried: 1000,
  beds: [row(1), row(5), row(9)],
};
const ASK: FillAsk = {
  versionId: '',
  groups: [{ items: [{ part: 0, count: 1 }] }],
  counts: [1, 5, 10, 20],
  most: true,
  spacing: 2,
  printers: [],
  names: ['Bracket'],
};

function answerFills(method: string, path: string, body: unknown) {
  if (method === 'GET') return { status: 200, body: { computeAt: farm.computeAt, job: farm.job } };
  farm.calls.push([path, body]);
  if (farm.refuses) return { status: 403, body: { code: 'fill_in_browser_only', error: 'No' } };
  if (path === '/api/fills') farm.job = farm.renames ?? jobOf(body as FillAsk);
  else if (farm.job !== null) {
    const what = path.slice(path.lastIndexOf('/') + 1);
    const change =
      what === 'stop' ? { state: 'stopped' as const, aimed: 1000 } : { state: 'waiting' as const };
    const { project } = (body ?? {}) as { project?: number };
    const projects = farm.job.projects.map((each, at) =>
      project === undefined || project === at ? { ...each, ...change } : each,
    );
    const state = { stop: 'ended', pause: 'interrupted' }[what] ?? 'running';
    farm.job = { ...farm.job, state: state as FillJob['state'], projects };
  }
  return { status: 200, body: farm.job };
}

function serve(files: Record<string, Uint8Array>, plates = [BRACKET, MOUSE]) {
  const json = fakeFetch((method, path, body) => {
    if (path.startsWith('/api/fills')) return answerFills(method, path, body);
    if (path === '/api/plates/fill') {
      asked.push(body as FillBody);
      return answer === null
        ? { status: 404, body: { code: 'version_not_found', error: 'No such plate version' } }
        : { status: 200, body: answer(body as FillBody) };
    }
    if (path === '/api/auth/me') {
      return {
        status: 200,
        body: me({
          username: 'tabby',
          permissions: ['printers.view', ...PRODUCTION_VIEWS, ...rights],
        }),
      };
    }
    if (path === '/api/plates') return { status: 200, body: plates };
    if (path.endsWith('/filled-bed') && waitsFor !== null) return { status: 200, body: waitsFor };
    if (path === '/api/products') {
      const lines = [
        { partId: HANDLE.id, quantity: 1 },
        { partId: CLIP.id, quantity: 3 },
      ];
      return { status: 200, body: [{ id: id('000d1'), name: 'Cat wand', lines }] };
    }
    if (path === '/api/parts') return { status: 200, body: PARTS };
    if (/^\/api\/plate-versions\/.+\/objects$/.test(path)) return { status: 200, body: confirmed };
    if (path === '/api/printer-profiles') {
      return { status: 200, body: profiles };
    }
    if (path === '/api/printer-models') {
      const bed = rectangle(200, 200, 180) as never;
      return {
        status: 200,
        body: [
          printerModel({ name: 'Cat Tower', bed }),
          printerModel({ id: MITTENS.modelId, name: 'Mittens', bed }),
          printerModel({ id: EMPTY.modelId, name: 'Whiskers', bed }),
        ],
      };
    }
    return { status: 404, body: { code: 'not_found', error: 'Not here' } };
  });
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://farm.cats');
    if (/^\/api\/fills\/.+\/projects\/\d+$/.test(url.pathname)) {
      farm.calls.push([url.pathname + url.search, null]);
      return new Response(bracket as Uint8Array<ArrayBuffer>);
    }
    if (url.pathname === '/api/plates/fill/project') {
      if (keepsNot !== null) {
        return Response.json({ code: 'storage_full', error: keepsNot }, { status: 507 });
      }
      const sent = input instanceof Request ? input : new Request(url, init);
      kept.push({
        beds: (url.searchParams.get('beds') ?? '').split(','),
        bytes: new Uint8Array(await sent.arrayBuffer()),
      });
      return Response.json({ plateIds: [] });
    }
    const version = /^\/api\/plate-versions\/(.+)\/project$/.exec(url.pathname)?.[1];
    if (version === undefined) return json(input, init);
    const file = files[version];
    return file === undefined
      ? new Response(null, { status: 404 })
      : new Response(file as Uint8Array<ArrayBuffer>);
  };
}

const versionOf = (of: typeof BRACKET) => of.versions[0]?.id as string;

function open(fetch: typeof globalThis.fetch, of = BRACKET, page = '/fill') {
  const history = createMemoryHistory({ initialEntries: [`/plates/${of.id}${page}`] });
  render(<App fetch={fetch} clock={new FakeClock(TEST_NOW)} history={history} />);
  return history;
}

let downloads: Array<{ name: string; blob: Blob }>;

beforeEach(() => {
  paused = false;
  pauseAt = null;
  asked = [];
  answer = null;
  kept = [];
  keepsNot = null;
  waitsFor = null;
  confirmed = [];
  profiles = [EMPTY, MITTENS, TOWER];
  rights = [];
  downloads = [];
  farm = { computeAt: 'choose', job: null, calls: [], refuses: false };
  localStorage.clear();
  vi.stubGlobal('WebSocket', SilentSocket);
  const blobs = new Map<string, Blob>();
  URL.createObjectURL = (blob: Blob) => {
    const url = `blob:cats/${blobs.size}`;
    blobs.set(url, blob);
    return url;
  };
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push({ name: this.download, blob: blobs.get(this.href) as Blob });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const bytesOf = async (index: number) =>
  new Uint8Array(await (downloads[index] as { blob: Blob }).blob.arrayBuffer());

/** The captions of the drawn beds of a printer. */
const bedsIn = (row: HTMLElement) =>
  within(row)
    .getAllByText(/^×\d+$/)
    .map((caption) => caption.textContent);
const rowOf = async (printer: string) =>
  (await screen.findByRole('checkbox', { name: new RegExp(printer) })).closest('li') as HTMLElement;

/** Names every project with a number, as the farm does when the name is taken. */
const numbered = ({ projects }: FillBody) => ({
  projects: projects.map(({ name, counts }) => ({
    name: `${name} 2`,
    fileName: `${name} 2 Cat Tower 0.4`,
    beds: counts.map((count) => ({
      id: `bed-${count}`,
      count,
      name: `${name} 2 ×${count} – Cat Tower 0.4`,
      plateId: id(`d${String(count).padStart(4, '0')}`),
      plateName: `${name} 2 ×${count} – Cat Tower 0.4`,
      made: count > 1,
    })),
  })),
});

describe('filling a bed', () => {
  it('lays out the wanted counts and the largest, and downloads one project', async () => {
    const user = userEvent.setup();
    open(serve({ [versionOf(BRACKET)]: bracket }));
    expect(
      await screen.findByText('Part “Bracket.stl & 100” from the project of version 3'),
    ).toBeInTheDocument();
    const row = await rowOf('Cat Tower');
    // Three by three of 60 mm on 200 mm.
    await within(row).findByText('At most 9 fit');
    expect(bedsIn(row)).toEqual(['×1', '×5', '×9']);
    expect(
      within(row).getByText('×10 and ×20 do not fit, so the project gets no such beds.'),
    ).toBeInTheDocument();
    expect(screen.getByText(/could not run the denser search/)).toBeInTheDocument();
    expect(screen.getByText(/The slicer decides on the brim here/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Download the project' }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(downloads[0]?.name).toBe('Bracket Cat Tower 0.4.3mf');
    const project = openProject(await bytesOf(0));
    expect(project.plates.map(({ name, parts }) => [name, parts[0]?.copies])).toEqual([
      ['Bracket ×1 – Cat Tower 0.4', 1],
      ['Bracket ×5 – Cat Tower 0.4', 5],
      ['Bracket ×9 – Cat Tower 0.4', 9],
    ]);
    expect(
      screen.getByRole('link', { name: 'Download Bracket Cat Tower 0.4.3mf' }),
    ).toHaveAttribute('download', 'Bracket Cat Tower 0.4.3mf');
  });

  it('adds a count and leaves out an unticked one', async () => {
    const user = userEvent.setup();
    open(serve({ [versionOf(BRACKET)]: bracket }));
    const row = await rowOf('Cat Tower');
    await within(row).findByText('At most 9 fit');
    await user.click(screen.getByRole('checkbox', { name: '5' }));
    await user.click(screen.getByRole('button', { name: 'Add a count' }));
    const field = screen.getByRole('textbox', { name: 'Another count' });
    await user.clear(field);
    await user.type(field, '7{Enter}');
    expect(await screen.findByRole('checkbox', { name: '7' })).toBeChecked();
    await waitFor(() => expect(bedsIn(row)).toEqual(['×1', '×7', '×9']));
  });

  it('gives another printer a project with its own settings, both in one archive', async () => {
    const user = userEvent.setup();
    const mouse = save({
      meshes: { mouse: box(30, 30) },
      settings: { ...bed(150), layer_height: '0.3' },
    });
    open(serve({ [versionOf(BRACKET)]: bracket, [versionOf(MOUSE)]: mouse }));
    const row = await rowOf('Mittens');
    await user.click(within(row).getByRole('checkbox'));
    await within(row).findByText('At most 4 fit');
    expect(bedsIn(row)).toEqual(['×1', '×4']);
    await within(await rowOf('Cat Tower')).findByText('At most 9 fit');

    await user.click(screen.getByRole('button', { name: 'Download 2 projects' }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(downloads[0]?.name).toBe('Bracket Cat Tower 0.4 + Mittens 180.zip');
    const files = unzipSync(await bytesOf(0));
    expect(Object.keys(files)).toEqual(['Bracket Cat Tower 0.4.3mf', 'Bracket Mittens 180.3mf']);
    const mittens = openProject(files['Bracket Mittens 180.3mf'] as Uint8Array);
    expect(mittens.settings.layer_height).toBe('0.3');
    expect(mittens.plates[0]?.name).toBe('Bracket ×1 – Mittens 180');
  });

  it('gives a printer that has no file a project without settings', async () => {
    const user = userEvent.setup();
    profiles = [{ ...EMPTY, nozzleDiameters: [0.6] }, TOWER];
    open(serve({ [versionOf(BRACKET)]: bracket }));
    const row = await rowOf('Whiskers');
    await user.click(within(row).getByRole('checkbox'));
    await within(row).findByText('At most 9 fit');
    expect(within(row).getByText(/^No settings in this project: choose/)).toBeInTheDocument();
    expect(within(row).queryByText('Settings from the file')).not.toBeInTheDocument();
    const copies = () => screen.queryByText(/A project without settings gets separate copies/);
    expect(copies()).not.toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'Instances' }));
    expect(copies()).toBeInTheDocument();
    await user.click(within(await rowOf('Cat Tower')).getByRole('checkbox'));

    await user.click(screen.getByRole('button', { name: 'Download the project' }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(downloads[0]?.name).toBe('Bracket Whiskers 300.3mf');
    const { settings, plates } = openProject(await bytesOf(0));
    expect(plates.at(-1)?.name).toBe('Bracket ×9 – Whiskers 300');
    expect(settings.nozzle_diameter).toEqual(['0.6']);
    expect(settings).not.toHaveProperty('layer_height');
  });

  it('leaves the settings of a file out when asked to', async () => {
    const user = userEvent.setup();
    open(serve({ [versionOf(BRACKET)]: bracket }));
    const row = await rowOf('Cat Tower');
    await within(row).findByText('At most 9 fit');
    expect(within(row).queryByText(/^No settings in this project/)).not.toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: /Settings from the file/ }));
    await user.click(await screen.findByRole('option', { name: 'Without settings' }));
    expect(within(row).getByText(/^No settings in this project/)).toBeInTheDocument();
    await within(row).findByText('At most 9 fit');
    await user.click(screen.getByRole('button', { name: 'Download the project' }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(openProject(await bytesOf(0)).settings).not.toHaveProperty('layer_height');
  });

  it('says that parts of several filaments need settings', async () => {
    const user = userEvent.setup();
    const two = save({
      meshes: { Handle: box(100, 20), Clip: box(20, 20) },
      objects: [
        { id: 100, file: 'Handle', settings: { extruder: '1' } },
        { id: 101, file: 'Clip', settings: { extruder: '2' } },
      ],
      settings: { filament_type: ['PLA', 'PETG'], enable_prime_tower: '0' },
    });
    open(serve({ [versionOf(BRACKET)]: two }));
    await within(await rowOf('Cat Tower')).findByText(/^At most \d+ sets fit/);
    const row = await rowOf('Whiskers');
    await user.click(within(row).getByRole('checkbox'));
    await within(row).findByText(/^Several filaments may need a prime tower/);
    await user.click(screen.getByRole('radio', { name: 'Each on its own' }));
    await waitFor(() => expect(within(row).getAllByText(/^At most \d+ fit/)).toHaveLength(2));
  });

  it('takes the settings of the part from the chosen file when that has it', async () => {
    const user = userEvent.setup();
    const changed = { different_settings_to_system: ['wall_loops', '', ''], wall_loops: '6' };
    const from = save({
      meshes: { 'Bracket.stl': box(60, 60) },
      settings: { ...changed, brim_type: 'no_brim' },
    });
    // Its brim leaves room for one bracket less in each row.
    const own = { brim_type: 'outer_only', brim_width: '8', brim_object_gap: '0' };
    const theirs = save({
      meshes: { mouse: box(30, 30), 'Bracket.stl': box(60, 60) },
      plates: [
        { name: 'Mice', holds: [[100, 0]] },
        { name: 'Brackets', holds: [[101, 0]] },
      ],
      objects: [
        { id: 100, file: 'mouse' },
        { id: 101, file: 'Bracket.stl', settings: { ...own, sparse_infill_density: '40%' } },
      ],
      settings: { wall_loops: '2' },
    });
    const both = plate('0002', 'Toys', MITTENS.id, { plate: 2, checked: true });
    open(serve({ [versionOf(BRACKET)]: from, [versionOf(both)]: theirs }, [BRACKET, both]));
    const row = await rowOf('Mittens');
    await user.click(within(row).getByRole('checkbox'));
    await within(row).findByText('At most 4 fit');
    await user.click(await rowOf('Cat Tower').then((tower) => within(tower).getByRole('checkbox')));
    await user.click(screen.getByRole('button', { name: 'Download the project' }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    const part = openProject(await bytesOf(0)).plates[0]?.parts[0];
    expect(part?.settings).toMatchObject({ ...own, sparse_infill_density: '40%' });
    expect(part?.settings).not.toHaveProperty('wall_loops');
  });

  it('writes separate copies, or instances once they are chosen, and remembers it', async () => {
    const user = userEvent.setup();
    const objects = async (index: number) => {
      const { files } = openProject(await bytesOf(index));
      const model = new TextDecoder().decode(files['3D/3dmodel.model']);
      return [...model.matchAll(/<item /g)].length - [...model.matchAll(/<object /g)].length;
    };
    open(serve({ [versionOf(BRACKET)]: bracket }));
    await within(await rowOf('Cat Tower')).findByText('At most 9 fit');
    expect(screen.getByRole('radio', { name: 'Separate copies' })).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Download the project' }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(await objects(0)).toBe(0);

    await user.click(screen.getByRole('radio', { name: 'Instances' }));
    await user.click(screen.getByRole('button', { name: 'Download the project' }));
    await waitFor(() => expect(downloads).toHaveLength(2));
    // One object, fifteen times.
    expect(await objects(1)).toBe(14);
    cleanup();
    open(serve({ [versionOf(BRACKET)]: bracket }));
    expect(await screen.findByRole('radio', { name: 'Instances' })).toBeChecked();
  });

  it('shows every printer profile, and computes for the ticked ones only', async () => {
    const user = userEvent.setup();
    const lost = { ...EMPTY, id: id('000e5'), name: 'Whiskers lost', modelId: id('000b9') };
    profiles = [EMPTY, COPY, MITTENS, TOWER, lost];
    open(serve({ [versionOf(BRACKET)]: bracket }));
    const tower = await rowOf('Cat Tower 0.4');
    await within(tower).findByText('At most 9 fit');
    const printers = screen.getByRole('region', { name: 'Printers' });
    const boxes = within(printers).getAllByRole('checkbox');
    expect(boxes.map((box) => box.closest('label')?.textContent)).toEqual([
      expect.stringMatching(/^Cat Tower 0\.4/),
      expect.stringMatching(/^Cat Tower copy/),
      expect.stringMatching(/^Mittens 180/),
      expect.stringMatching(/^Whiskers lost/),
      expect.stringMatching(/^Whiskers 300/),
    ]);
    expect(boxes.map((box) => (box as HTMLInputElement).checked)).toEqual([
      true,
      false,
      false,
      false,
      false,
    ]);
    // Only a model with several profiles has a heading.
    expect(
      within(printers)
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual(['Cat Tower']);

    const off = within(await rowOf('Whiskers lost')).getByRole('checkbox');
    expect(off).toBeDisabled();
    expect(off).toHaveAccessibleDescription('The farm does not know the bed of this printer.');
    expect(within(await rowOf('Whiskers 300')).getByRole('checkbox')).toBeEnabled();
    const mittens = await rowOf('Mittens');
    expect(within(mittens).getByRole('checkbox')).toBeEnabled();
    expect(within(mittens).queryByRole('button')).not.toBeInTheDocument();
    expect(within(mittens).queryByText(/^×/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download the project' })).toBeEnabled();

    await user.click(within(tower).getByRole('checkbox'));
    expect(screen.getByRole('button', { name: 'Download the project' })).toBeDisabled();
  });

  it('fills with whole sets, or with each part on its own', async () => {
    const user = userEvent.setup();
    open(serve({ [versionOf(BRACKET)]: wand }));
    const row = await rowOf('Cat Tower');
    await within(row).findByText(/^At most \d+ sets fit$/);
    expect(screen.getByRole('heading', { name: 'How many sets on the bed' })).toBeInTheDocument();
    const clips = screen.getByRole('textbox', { name: /^Clip/ });
    expect(clips).toHaveValue('3');

    await user.click(screen.getByRole('radio', { name: 'Each on its own' }));
    expect(screen.queryByRole('textbox', { name: /^Clip/ })).not.toBeInTheDocument();
    await waitFor(() => expect(within(row).getAllByText(/^At most \d+ fit$/)).toHaveLength(2));
    expect(within(row).getByRole('heading', { name: /^Handle/ })).toBeInTheDocument();
    expect(within(row).getByRole('heading', { name: /^Clip/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download 2 projects' })).toBeEnabled();
  });

  it('lays out only the ticked parts', async () => {
    const user = userEvent.setup();
    open(serve({ [versionOf(BRACKET)]: wand }));
    const row = await rowOf('Cat Tower');
    const part = (name: RegExp) => screen.getByRole('checkbox', { name });
    expect(part(/^Handle/)).toBeChecked();
    expect(part(/^Clip/)).toBeChecked();
    await user.click(screen.getByRole('radio', { name: 'Each on its own' }));
    await waitFor(() => expect(within(row).getAllByText(/^At most \d+ fit$/)).toHaveLength(2));

    await user.click(part(/^Handle/));
    expect(within(row).getAllByText(/^At most \d+ fit$/)).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Download the project' }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(downloads[0]?.name).toBe('Clip & 101 Cat Tower 0.4.3mf');

    // The beds of the handle are there at once.
    await user.click(part(/^Handle/));
    expect(within(row).getAllByText(/^At most \d+ fit$/)).toHaveLength(2);

    // In sets a part is left out the same way, and its count waits for it.
    await user.click(part(/^Clip/));
    await user.click(screen.getByRole('radio', { name: 'Together, in sets' }));
    expect(screen.getByRole('textbox', { name: /^Clip/ })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: /^Clip/ })).toHaveValue('3');
    expect(screen.getByRole('button', { name: /^One less Handle/ })).toBeDisabled();

    await user.click(part(/^Handle/));
    expect(screen.getByText(/^No part is ticked, so there is nothing to lay out\./)).toBeVisible();
    expect(screen.getByText('Tick at least one part.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Download the project' })).toBeDisabled();
  });

  it('shows no checkbox for the only part', async () => {
    open(serve({ [versionOf(BRACKET)]: bracket }));
    await rowOf('Cat Tower');
    expect(screen.queryByRole('checkbox', { name: /^Bracket/ })).not.toBeInTheDocument();
  });

  describe('the names of the parts', () => {
    const nameOf = (part: string) =>
      screen.getByRole('textbox', { name: `Name of “${part}” in the project` });
    const objects = async (index: number) =>
      openProject(await bytesOf(index)).plates.map(({ name, parts }) => [
        name,
        ...new Set(parts.map((part) => part.name)),
      ]);

    it('go into the project, its beds and its file, and start no search', async () => {
      const user = userEvent.setup();
      open(serve({ [versionOf(BRACKET)]: bracket }));
      const row = await rowOf('Cat Tower');
      await within(row).findByText('At most 9 fit');
      const field = screen.getByRole('textbox', { name: 'Name of the part in the project' });
      expect(field).toHaveValue('Bracket');
      paused = true;
      await user.clear(field);
      await user.type(field, '  Paw   holder & "co"{Enter}');
      expect(field).toHaveValue('Paw holder & "co"');
      expect(screen.getByText('Was “Bracket”')).toBeInTheDocument();
      expect(within(row).getByText('At most 9 fit')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Download the project' }));
      await waitFor(() => expect(downloads).toHaveLength(1));
      expect(downloads[0]?.name).toMatch(/^Paw holder & .*co.* Cat Tower 0\.4\.3mf$/);
      expect((await objects(0))[0]).toEqual([
        expect.stringMatching(/^Paw holder & .*×1 – Cat Tower 0\.4$/),
        'Paw holder & "co"',
      ]);

      await user.clear(field);
      await user.tab();
      expect(field).toHaveValue('Bracket');
      expect(screen.queryByText(/^Was/)).not.toBeInTheDocument();
    });

    it('tell two parts apart', async () => {
      const user = userEvent.setup();
      open(serve({ [versionOf(BRACKET)]: wand }));
      await within(await rowOf('Cat Tower')).findByText(/^At most \d+ sets fit$/);
      await user.clear(nameOf('Handle & 100'));
      await user.type(nameOf('Handle & 100'), 'Wand');
      await user.clear(nameOf('Clip & 101'));
      await user.type(nameOf('Clip & 101'), 'wand');
      await user.tab();
      expect(nameOf('Clip & 101')).toHaveValue('wand 2');
      await user.click(screen.getByRole('button', { name: 'Download the project' }));
      await waitFor(() => expect(downloads).toHaveLength(1));
      expect(downloads[0]?.name).toBe('Wand + 3 wand 2 Cat Tower 0.4.3mf');
      expect((await objects(0))[0]?.slice(1)).toEqual(['Wand', 'wand 2']);
    });

    it('of a part the farm has are for the project only, which it learns with the plates', async () => {
      confirmed = [{ name: 'Bracket.stl_100_id_0_copy_0', partId: BRACKET_ID }];
      const user = userEvent.setup();
      rights = MAKER;
      answer = numbered;
      open(serve({ [versionOf(BRACKET)]: bracket }));
      await within(await rowOf('Cat Tower')).findByText('At most 9 fit');
      const field = screen.getByRole('textbox', { name: 'Name of the part in the project' });
      await user.clear(field);
      await user.type(field, 'Paw holder');
      await user.click(screen.getByRole('radio', { name: /^Only download the projects/ }));
      expect(screen.getByText(/The farm may not recognise a renamed part/)).toBeInTheDocument();
      await user.click(screen.getByRole('radio', { name: /^Create plates/ }));
      expect(
        screen.queryByText(/The farm may not recognise a renamed part/),
      ).not.toBeInTheDocument();
      await user.click(
        screen.getByRole('button', { name: 'Create plates and download the project' }),
      );
      await waitFor(() => expect(downloads).toHaveLength(1));
      const [version] = asked;
      expect(version?.projects[0]).toMatchObject({
        name: 'Paw holder',
        objects: [{ count: 1, renamedTo: 'Paw holder' }],
      });
      expect((await objects(0))[0]).toEqual(['Paw holder 2 ×1 – Cat Tower 0.4', 'Paw holder']);
    });

    it('come back from the catalog, one or all, where the farm knows the part', async () => {
      confirmed = [
        { name: 'Handle_100_id_0_copy_0', partId: HANDLE.id },
        { name: 'Clip_101_id_1_copy_0', partId: CLIP.id },
      ];
      const user = userEvent.setup();
      open(serve({ [versionOf(BRACKET)]: wand }));
      await rowOf('Cat Tower');
      const button = (name: RegExp) => screen.queryByRole('button', { name });
      const type = async (part: string, name: string) => {
        await user.clear(nameOf(part));
        await user.type(nameOf(part), `${name}{Enter}`);
      };
      expect(button(/from the catalog/)).not.toBeInTheDocument();
      await type('Wand handle', 'Grip');
      expect(button(/^Take all names/)).not.toBeInTheDocument();
      button(/^Take the name from the catalog: “Wand handle”$/)?.focus();
      await user.keyboard('{Enter}');
      expect(nameOf('Wand handle')).toHaveValue('Wand handle');
      expect(nameOf('Wand handle')).toHaveFocus();
      expect(button(/from the catalog/)).not.toBeInTheDocument();

      await type('Wand handle', 'Grip');
      await type('Feather clip', 'Paw');
      await user.click(screen.getByRole('button', { name: 'Take all names from the catalog' }));
      expect(nameOf('Wand handle')).toHaveValue('Wand handle');
      expect(nameOf('Feather clip')).toHaveValue('Feather clip');
    });

    it('have no button for a part the farm does not know', async () => {
      const user = userEvent.setup();
      open(serve({ [versionOf(BRACKET)]: wand }));
      await rowOf('Cat Tower');
      await user.type(nameOf('Handle & 100'), ' long{Enter}');
      expect(screen.getByText('Was “Handle & 100”')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /from the catalog/ })).not.toBeInTheDocument();
    });
  });

  it('says why a printer cannot take the part and offers nothing to download', async () => {
    open(
      serve({ [versionOf(BRACKET)]: save({ meshes: { rail: box(60, 60) }, settings: bed(50) }) }),
    );
    expect(await screen.findByText(/is larger than this bed$/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download the project' })).toBeDisabled();
    expect(screen.getByText('There is no bed to put into a project yet.')).toBeInTheDocument();
  });

  it('never lays out more bed than the farm says the printer has', async () => {
    const wide = save({ meshes: { bracket: box(60, 60) }, settings: bed(400) });
    open(serve({ [versionOf(BRACKET)]: wide }));
    // 400 mm in the file, 200 mm on the farm.
    await within(await rowOf('Cat Tower')).findByText('At most 9 fit');
  });

  it('"Enough" ends a search and "Search more" goes on', async () => {
    const user = userEvent.setup();
    open(serve({ [versionOf(BRACKET)]: bracket }));
    const row = await rowOf('Cat Tower');
    await user.click(screen.getByRole('checkbox', { name: 'As many as fit' }));
    await within(row).findByText('The beds are ready');
    paused = true;
    await user.click(screen.getByRole('checkbox', { name: 'As many as fit' }));
    const most = Number(bedsIn(row).at(-1)?.slice(1));
    await user.click(await within(row).findByRole('button', { name: 'Enough' }));
    expect(within(row).getByText(`${most} fit`)).toBeInTheDocument();
    paused = false;
    await user.click(within(row).getByRole('button', { name: 'Search more' }));
    await within(row).findByText('At most 9 fit');
  });

  it('after "Enough" does not say that a count nobody finished looking for does not fit', async () => {
    const user = userEvent.setup();
    pauseAt = 5;
    open(serve({ [versionOf(BRACKET)]: bracket }));
    const row = await rowOf('Cat Tower');
    await user.click(await within(row).findByRole('button', { name: 'Enough' }));
    expect(
      within(row).getByText(/^No bed was found for .*×20 before the search was stopped/),
    ).toBeInTheDocument();
    expect(within(row).queryByText(/not fit, so/)).not.toBeInTheDocument();
    pauseAt = null;
    paused = false;
    await user.click(within(row).getByRole('button', { name: 'Search more' }));
    expect(await within(row).findByText(/×20 do(es)? not fit, so/)).toBeInTheDocument();
    expect(within(row).queryByText(/^No bed was found/)).not.toBeInTheDocument();
  });

  it('asks before beds that were not downloaded are lost', async () => {
    const user = userEvent.setup();
    const history = open(serve({ [versionOf(BRACKET)]: bracket }));
    await within(await rowOf('Cat Tower')).findByText('At most 9 fit');
    await user.click(screen.getByRole('link', { name: BRACKET.name }));
    const dialog = await screen.findByRole('dialog', { name: 'Leave without the projects?' });
    await user.click(within(dialog).getByRole('button', { name: 'Stay' }));
    expect(history.location.pathname).toMatch(/fill$/);

    await user.click(screen.getByRole('button', { name: 'Download the project' }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    await user.click(screen.getByRole('link', { name: BRACKET.name }));
    await waitFor(() => expect(history.location.pathname).not.toMatch(/fill$/));
  });

  describe('for someone who may make plates', () => {
    it('creates the plates first and names the project as the farm says', async () => {
      confirmed = [
        { name: 'Handle_100_id_0_copy_0', partId: HANDLE.id },
        ...[101, 102, 103].map((object) => ({
          name: `Clip_${object}_id_1_copy_0`,
          partId: CLIP.id,
        })),
      ];
      const user = userEvent.setup();
      rights = MAKER;
      answer = numbered;
      open(serve({ [versionOf(BRACKET)]: wand }));
      await within(await rowOf('Cat Tower')).findByText(/^At most \d+ sets fit$/);
      expect(
        screen.getByRole('radio', { name: /^Create plates and download the projects/ }),
      ).toBeChecked();
      for (const count of ['5', '10', '20']) {
        await user.click(screen.getByRole('checkbox', { name: count }));
      }
      await user.click(
        screen.getByRole('button', { name: 'Create plates and download the project' }),
      );
      await waitFor(() => expect(downloads).toHaveLength(1));
      expect(asked).toEqual([
        {
          versionId: versionOf(BRACKET),
          projects: [
            {
              name: 'Cat wand',
              printerProfileId: TOWER.id,
              objects: [
                { name: 'Handle & 100', count: 1, renamedTo: 'Wand handle' },
                { name: 'Clip & 101', count: 3, renamedTo: 'Feather clip' },
              ],
              counts: [1, expect.any(Number)],
            },
          ],
        },
      ]);
      const most = asked[0]?.projects[0]?.counts[1];
      expect(downloads[0]?.name).toBe('Cat wand 2 Cat Tower 0.4.3mf');
      expect(openProject(await bytesOf(0)).plates.map(({ name }) => name)).toEqual([
        'Cat wand 2 ×1 – Cat Tower 0.4',
        `Cat wand 2 ×${most} – Cat Tower 0.4`,
      ]);
      expect(
        screen.getByText('1 plate was created on the farm. 1 bed goes to a plate that was there.'),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('link', { name: `Cat wand 2 ×${most} – Cat Tower 0.4` }),
      ).toHaveAttribute('href', expect.stringMatching(/^\/plates\//));
      // The plates' pages have the same file from now on.
      expect(kept).toEqual([{ beds: ['bed-1', `bed-${most}`], bytes: await bytesOf(0) }]);
    });

    it('says when the farm did not keep the project, and gives it again', async () => {
      const user = userEvent.setup();
      rights = MAKER;
      answer = numbered;
      keepsNot = 'No room';
      open(serve({ [versionOf(BRACKET)]: bracket }));
      await within(await rowOf('Cat Tower')).findByText('At most 9 fit');
      await user.click(
        screen.getByRole('button', { name: 'Create plates and download the project' }),
      );
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('almost out of disk space');
      expect(downloads).toHaveLength(1);
      keepsNot = null;
      await user.click(within(alert).getByRole('button', { name: 'Send again' }));
      await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
      expect(kept).toMatchObject([{ beds: ['bed-1', 'bed-5', 'bed-9'] }]);
      expect(downloads).toHaveLength(1);
    });

    it('only downloads when asked to', async () => {
      const user = userEvent.setup();
      rights = MAKER;
      open(serve({ [versionOf(BRACKET)]: bracket }));
      await within(await rowOf('Cat Tower')).findByText('At most 9 fit');
      await user.click(screen.getByRole('radio', { name: /^Only download the projects/ }));
      await user.click(screen.getByRole('button', { name: 'Download the project' }));
      await waitFor(() => expect(downloads).toHaveLength(1));
      expect(asked).toEqual([]);
      expect(kept).toEqual([]);
      expect(downloads[0]?.name).toBe('Bracket Cat Tower 0.4.3mf');
    });

    it('says that no plates were created and still downloads without them', async () => {
      const user = userEvent.setup();
      rights = MAKER;
      open(serve({ [versionOf(BRACKET)]: bracket }));
      await within(await rowOf('Cat Tower')).findByText('At most 9 fit');
      await user.click(
        screen.getByRole('button', { name: 'Create plates and download the project' }),
      );
      expect(await screen.findByRole('alert')).toHaveTextContent('No plates were created.');
      expect(downloads).toEqual([]);
      await user.click(screen.getByRole('radio', { name: /^Only download the projects/ }));
      await user.click(screen.getByRole('button', { name: 'Download the project' }));
      await waitFor(() => expect(downloads).toHaveLength(1));
    });
  });

  describe('on the server', () => {
    const SLOW = { timeout: 5000 };
    const place = (name: string) => screen.findByRole('radio', { name });
    const ask = { ...ASK, versionId: versionOf(BRACKET) };
    const own = { printerProfileId: TOWER.id, versionId: versionOf(BRACKET) };

    beforeEach(() => {
      rights = ['files.upload'];
    });

    it('asks the server, shows what it finds and can be left', async () => {
      const user = userEvent.setup();
      paused = true;
      const history = open(serve({ [versionOf(BRACKET)]: bracket }));
      expect(await place('In the browser')).toBeChecked();
      expect(farm.calls).toEqual([]);
      await user.click(await place('On the server'));
      const row = await rowOf('Cat Tower');
      await waitFor(() => expect(farm.calls).toHaveLength(1), SLOW);
      expect(farm.calls).toMatchObject([['/api/fills', { ...ask, printers: [own] }]]);
      expect(await screen.findByText(/^The server is searching/)).toBeInTheDocument();

      farm.job = { ...jobOf({ ...ask, printers: [own] }, ENDED), state: 'ended' };
      await within(row).findByText('At most 9 fit', {}, SLOW);
      expect(bedsIn(row)).toEqual(['×1', '×5', '×9']);
      expect(screen.queryByText(/^The server is searching/)).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Download the project' }));
      await waitFor(() => expect(downloads).toHaveLength(1));
      expect(farm.calls.at(-1)?.[0]).toBe(
        `/api/fills/${farm.job.id}/projects/0?name=Bracket&counts=1%2C5%2C9&as=copies`,
      );
      expect(downloads[0]?.name).toBe('Bracket Cat Tower 0.4.3mf');
      await user.click(screen.getByRole('checkbox', { name: '5' }));
      await user.click(screen.getByRole('link', { name: BRACKET.name }));
      await waitFor(() => expect(history.location.pathname).not.toMatch(/fill$/));
    });

    it('asks for a printer without settings, and opens with it again', async () => {
      const user = userEvent.setup();
      const bare = { printerProfileId: EMPTY.id, versionId: null };
      open(serve({ [versionOf(BRACKET)]: bracket }));
      await user.click(await place('On the server'));
      await user.click(within(await rowOf('Whiskers')).getByRole('checkbox'));
      await user.click(within(await rowOf('Cat Tower')).getByRole('checkbox'));
      await waitFor(
        () => expect(farm.calls.at(-1)).toMatchObject(['/api/fills', { printers: [bare] }]),
        SLOW,
      );
      cleanup();
      const calls = farm.calls.length;
      farm.job = { ...jobOf({ ...ask, printers: [bare] }, ENDED), state: 'ended' };
      open(serve({ [versionOf(BRACKET)]: bracket }));
      const row = await rowOf('Whiskers');
      await within(row).findByText('At most 9 fit');
      expect(within(row).getByText(/^No settings in this project/)).toBeInTheDocument();
      expect(screen.getByText(/The slicer decides on the brim here/)).toBeInTheDocument();
      expect(farm.calls).toHaveLength(calls);
    });

    it('asks for the ticked parts only, and opens with them again', async () => {
      const user = userEvent.setup();
      open(serve({ [versionOf(BRACKET)]: wand }));
      await user.click(await place('On the server'));
      await user.click(screen.getByRole('radio', { name: 'Each on its own' }));
      await user.click(screen.getByRole('checkbox', { name: /^Handle/ }));
      const groups = [{ items: [{ count: 1 }] }];
      await waitFor(() => expect(farm.calls.at(-1)?.[1]).toMatchObject({ groups }), SLOW);
      cleanup();
      const calls = farm.calls.length;
      const body = farm.calls.at(-1)?.[1] as typeof ask & { printers: [] };
      farm.job = { ...jobOf(body, ENDED), state: 'ended' };
      open(serve({ [versionOf(BRACKET)]: wand }));
      expect(await screen.findByRole('checkbox', { name: /^Handle/ })).not.toBeChecked();
      expect(screen.getByRole('checkbox', { name: /^Clip/ })).toBeChecked();
      expect(farm.calls).toHaveLength(calls);
    });

    it('keeps the names of the parts, and has them before it writes a project', async () => {
      const user = userEvent.setup();
      const request = { ...ask, printers: [own] };
      farm.job = { ...jobOf(request, ENDED), state: 'ended' };
      open(serve({ [versionOf(BRACKET)]: bracket }));
      await rowOf('Cat Tower');
      const field = () => screen.getByRole('textbox', { name: 'Name of the part in the project' });
      await user.clear(field());
      await user.type(field(), 'Paw holder');
      const changed = { ...request, names: ['Paw holder'] };
      const renamed = { ...jobOf(changed, ENDED), state: 'ended' as const };
      farm.renames = renamed;
      await user.click(screen.getByRole('button', { name: 'Download the project' }));
      await waitFor(() => expect(downloads).toHaveLength(1));
      expect(farm.calls.map(([path]) => path)).toEqual([
        '/api/fills',
        expect.stringMatching(/projects\/0\?name=Paw(%20|\+)holder&counts=1%2C5%2C9/),
      ]);
      expect(farm.calls[0]?.[1]).toEqual(changed);

      cleanup();
      open(serve({ [versionOf(BRACKET)]: bracket }));
      await rowOf('Cat Tower');
      expect(field()).toHaveValue('Paw holder');
      await new Promise((resolve) => setTimeout(resolve, 1300));
      expect(farm.calls).toHaveLength(2);
    });

    it('writes the beds under the names of the plates the farm made', async () => {
      const user = userEvent.setup();
      rights = [...MAKER, 'files.upload'];
      answer = numbered;
      farm.job = { ...jobOf({ ...ask, printers: [own] }, ENDED), state: 'ended' };
      open(serve({ [versionOf(BRACKET)]: bracket }));
      await rowOf('Cat Tower');
      await user.click(
        screen.getByRole('button', { name: 'Create plates and download the project' }),
      );
      await waitFor(() => expect(downloads).toHaveLength(1));
      expect(asked[0]?.projects[0]?.counts).toEqual([1, 5, 9]);
      expect(farm.calls.at(-1)?.[0]).toMatch(/\?name=Bracket(%20|\+)2&counts=1%2C5%2C9&as=copies$/);
      expect(downloads[0]?.name).toBe('Bracket 2 Cat Tower 0.4.3mf');
    });

    it('opens with the search of last time and changes nothing by itself', async () => {
      const user = userEvent.setup();
      const mouse = { printerProfileId: MITTENS.id, versionId: versionOf(MOUSE) };
      const asked = { ...ask, counts: [1, 7], spacing: 4, printers: [mouse] };
      farm.job = { ...jobOf(asked, ENDED), state: 'ended' };
      open(serve({ [versionOf(BRACKET)]: bracket }));
      const row = await rowOf('Mittens');
      expect(within(row).getByText('At most 9 fit')).toBeInTheDocument();
      expect(await place('On the server')).toBeChecked();
      expect(screen.getByRole('textbox', { name: /^Space between parts/ })).toHaveValue('4');
      expect(screen.getByRole('checkbox', { name: '7' })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: '5' })).not.toBeChecked();
      expect(screen.getByRole('checkbox', { name: /Cat Tower/ })).not.toBeChecked();
      await new Promise((resolve) => setTimeout(resolve, 1300));
      expect(farm.calls).toEqual([]);

      await user.click(screen.getByRole('checkbox', { name: '5' }));
      await waitFor(() => expect(farm.calls).toHaveLength(1), SLOW);
      expect(farm.calls[0]?.[1]).toEqual({ ...asked, counts: [1, 7, 5] });
    });

    it('a search asked for in another order of printers is left as it is', async () => {
      const mouse = { printerProfileId: MITTENS.id, versionId: versionOf(MOUSE) };
      farm.job = { ...jobOf({ ...ask, printers: [mouse, own] }, ENDED), state: 'ended' };
      open(serve({ [versionOf(BRACKET)]: bracket }));
      for (const printer of ['Cat Tower', 'Mittens']) {
        expect(within(await rowOf(printer)).getByText('At most 9 fit')).toBeInTheDocument();
      }
      await new Promise((resolve) => setTimeout(resolve, 1300));
      expect(farm.calls).toEqual([]);
      expect(screen.queryByText(/another window/)).not.toBeInTheDocument();
    });

    it('a search that the restart of the server ended goes on when asked', async () => {
      const user = userEvent.setup();
      const some = { state: 'searching' as const, most: 5, beds: [row(1), row(5)] };
      farm.job = { ...jobOf({ ...ask, printers: [own] }, some), state: 'interrupted' };
      open(serve({ [versionOf(BRACKET)]: bracket }));
      const tower = await rowOf('Cat Tower');
      expect(within(tower).getByText('5 fit')).toBeInTheDocument();
      expect(
        screen.getByText(/^The search on the server stopped before its end/),
      ).toBeInTheDocument();
      expect(farm.calls).toEqual([]);
      await user.click(screen.getByRole('button', { name: 'Go on' }));
      await screen.findByText(/^The server is searching/);
      expect(farm.calls).toEqual([[`/api/fills/${farm.job?.id}/more`, {}]]);
    });

    it('says how many searches are before it, and why one failed', async () => {
      farm.job = { ...jobOf({ ...ask, printers: [own] }), state: 'waiting', before: 2 };
      open(serve({ [versionOf(BRACKET)]: bracket }));
      expect(await screen.findByText(/2 are before yours/)).toBeInTheDocument();
      farm.job = { ...farm.job, state: 'failed', problem: 'memory', before: 0 };
      expect(await screen.findByRole('alert', {}, SLOW)).toHaveTextContent(
        'This project needs more memory than the server gives a search.',
      );
      expect(screen.getByText('Stopped before a bed was found')).toBeInTheDocument();
    });

    it('"Enough" and "Search more" are about one printer', async () => {
      const user = userEvent.setup();
      const some = { state: 'searching' as const, most: 5, beds: [row(1), row(5)] };
      farm.job = jobOf({ ...ask, printers: [own] }, some);
      open(serve({ [versionOf(BRACKET)]: bracket }));
      const tower = await rowOf('Cat Tower');
      await user.click(await within(tower).findByRole('button', { name: 'Enough' }));
      await user.click(await within(tower).findByRole('button', { name: 'Search more' }));
      await waitFor(() =>
        expect(farm.calls).toEqual([
          [`/api/fills/${farm.job?.id}/stop`, { project: 0 }],
          [`/api/fills/${farm.job?.id}/more`, { project: 0 }],
        ]),
      );
    });

    it('the browser takes over with what the server found', async () => {
      const user = userEvent.setup();
      paused = true;
      const some = { state: 'searching' as const, most: 5, beds: [row(1), row(5)] };
      // The settings of the other printer are only loaded once the browser needs them.
      const mouse = { printerProfileId: MITTENS.id, versionId: versionOf(MOUSE) };
      farm.job = jobOf({ ...ask, printers: [own, mouse] }, some);
      const files = { [versionOf(BRACKET)]: bracket, [versionOf(MOUSE)]: bracket };
      open(serve(files));
      const printers = [await rowOf('Cat Tower'), await rowOf('Mittens')];
      await user.click(await place('In the browser'));
      await waitFor(() => expect(farm.job?.state).toBe('interrupted'));
      for (const printer of printers) {
        expect(await within(printer).findByText(/^5 fit/)).toBeInTheDocument();
        expect(bedsIn(printer)).toEqual(['×1', '×5']);
      }
      paused = false;
      for (const printer of printers) {
        await within(printer).findByText('At most 9 fit', {}, SLOW);
      }
      expect(localStorage.getItem('pb.fillCompute')).toBe('browser');
      expect(farm.calls).toEqual([[`/api/fills/${farm.job?.id}/pause`, undefined]]);
    });

    it('opens in the browser with a search that was taken there', async () => {
      localStorage.setItem('pb.fillCompute', 'browser');
      const some = { state: 'waiting' as const, most: 5, beds: [row(1), row(5)] };
      const asked = { ...ask, spacing: 4, printers: [own] };
      farm.job = { ...jobOf(asked, some), state: 'interrupted' };
      open(serve({ [versionOf(BRACKET)]: bracket }));
      await within(await rowOf('Cat Tower')).findByText('At most 9 fit', {}, SLOW);
      expect(await place('In the browser')).toBeChecked();
      expect(screen.getByRole('textbox', { name: /^Space between parts/ })).toHaveValue('4');
      expect(farm.calls).toEqual([]);
    });

    it('a search its person stopped on the server stays so in the browser', async () => {
      const user = userEvent.setup();
      const some = { state: 'stopped' as const, aimed: 1000, most: 5, beds: [row(1), row(5)] };
      farm.job = { ...jobOf({ ...ask, printers: [own] }, some), state: 'ended' };
      open(serve({ [versionOf(BRACKET)]: bracket }));
      const tower = await rowOf('Cat Tower');
      await user.click(await place('In the browser'));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(within(tower).getByText('5 fit')).toBeInTheDocument();
      expect(farm.calls).toEqual([]);
    });

    it('the server takes over with what the browser found', async () => {
      const user = userEvent.setup();
      pauseAt = 5;
      open(serve({ [versionOf(BRACKET)]: bracket }));
      const tower = await rowOf('Cat Tower');
      await within(tower).findByText(/^\d fit, trying/);
      await waitFor(() => expect(paused).toBe(true));
      const seen = bedsIn(tower);
      const shown = within(tower).getByText(/^\d fit, trying/).textContent;
      await user.click(await place('On the server'));
      expect(within(tower).getByText(shown as string)).toBeInTheDocument();
      expect(bedsIn(tower)).toEqual(seen);
      await waitFor(() => expect(farm.calls).toHaveLength(1), SLOW);
      const [path, body] = farm.calls[0] as [string, { found: FillJob['projects'] }];
      expect(path).toBe('/api/fills');
      const { found, ...rest } = body;
      expect(rest).toEqual({ ...ask, printers: [own] });
      expect(found).toMatchObject([
        { ...own, group: 0, bed: { width: 200, depth: 200, offset: [0, 0] }, aimed: 0 },
      ]);
      expect(found[0]?.beds.map(({ count }) => `×${count}`)).toEqual(seen);
      expect(found[0]?.beds.at(-1)?.placements).toHaveLength(found[0]?.most as number);
      expect(await screen.findByText(/^The server is searching/)).toBeInTheDocument();
      expect(bedsIn(tower)).toEqual(seen);
    });

    it('a printer whose file has no project any more says so', async () => {
      const printers = [own, { printerProfileId: MITTENS.id, versionId: versionOf(MOUSE) }];
      const job = jobOf({ ...ask, printers }, ENDED);
      const gone = { ...(job.projects[1] as FillJob['projects'][number]), problem: 'gone' };
      farm.job = { ...job, state: 'ended', projects: [job.projects[0] as typeof gone, gone] };
      open(serve({ [versionOf(BRACKET)]: bracket }));
      const mittens = await rowOf('Mittens');
      expect(within(mittens).getByRole('alert')).toHaveTextContent('no longer has its project');
      expect(screen.getByRole('button', { name: 'Download the project' })).toBeEnabled();
    });

    it('says why the server did not take a search and asks again', async () => {
      const user = userEvent.setup();
      farm.computeAt = 'server';
      farm.refuses = true;
      open(serve({ [versionOf(BRACKET)]: bracket }));
      const alert = await screen.findByRole('alert', {}, SLOW);
      expect(alert).toHaveTextContent('This farm fills beds in the browser only.');
      expect(screen.queryByRole('radio', { name: 'In the browser' })).not.toBeInTheDocument();
      farm.refuses = false;
      await user.click(within(alert).getByRole('button', { name: 'Try again' }));
      await screen.findByText(/^The server is searching/, {}, SLOW);
      expect(farm.calls).toHaveLength(2);
    });

    it('offers no server where the farm or the person has none', async () => {
      farm.computeAt = 'browser';
      open(serve({ [versionOf(BRACKET)]: bracket }));
      await within(await rowOf('Cat Tower')).findByText('At most 9 fit');
      expect(screen.queryByRole('radio', { name: 'On the server' })).not.toBeInTheDocument();
      expect(farm.calls).toEqual([]);
    });
  });

  it.each([['catalog.manage'], ['files.confirm']])(
    'offers no plates to someone with only %s',
    async (right) => {
      rights = [right];
      open(serve({ [versionOf(BRACKET)]: bracket }));
      await rowOf('Cat Tower');
      expect(screen.getByRole('button', { name: /^Download/ })).toBeInTheDocument();
      expect(screen.queryByRole('radio', { name: /^Create plates/ })).not.toBeInTheDocument();
    },
  );

  it('gives the reason in place of the parts for a damaged project', async () => {
    open(serve({ [versionOf(BRACKET)]: new Uint8Array([1, 2, 3]) }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The project is damaged.');
    expect(screen.queryByRole('heading', { name: 'Printers' })).not.toBeInTheDocument();
  });

  it('the plate page leads here, or says why it cannot', async () => {
    const user = userEvent.setup();
    const history = open(serve({ [versionOf(BRACKET)]: bracket }), BRACKET, '');
    await user.click(await screen.findByRole('button', { name: 'Fill the bed' }));
    await waitFor(() => expect(history.location.pathname).toBe(`/plates/${BRACKET.id}/fill`));
  });

  describe('from the page of a part', () => {
    const WAND = giving(plate('0004', 'Cat wand', TOWER.id), { [CLIP.id]: 3, [HANDLE.id]: 1 });
    const files = { [versionOf(WAND)]: wand, [versionOf(MOUSE)]: bracket };
    /** The objects of the wand's project as the farm knows them. */
    const named = () => {
      const opened = new Projects().openSource('wand', wand, 1);
      if (!opened.ok) throw new Error(opened.problem);
      return opened.value.parts.map(({ name }) => ({
        name,
        partId: name.startsWith('Clip') ? CLIP.id : HANDLE.id,
      }));
    };

    function openPart(plates: Array<typeof BRACKET>, page = `/parts/${CLIP.id}`) {
      const history = createMemoryHistory({ initialEntries: [page] });
      const fetch = serve(files, plates);
      render(<App fetch={fetch} clock={new FakeClock(TEST_NOW)} history={history} />);
      return history;
    }

    it('lays out only that part of a plate with several, and leads back to it', async () => {
      const user = userEvent.setup();
      confirmed = named();
      const history = openPart([WAND]);
      await user.click(await screen.findByRole('button', { name: 'Fill the bed' }));
      expect(await screen.findByRole('textbox', { name: /^Feather clip/ })).toHaveValue('1');
      expect(screen.getByRole('checkbox', { name: /^Feather clip/ })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: /^Wand handle/ })).not.toBeChecked();
      expect(history.location.pathname).toBe(`/plates/${WAND.id}/fill`);
      expect(screen.getByText('From the plate “Cat wand”, version 3')).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'How many parts on the bed' })).toBeVisible();
      const row = await rowOf('Cat Tower');
      await within(row).findByText(/^At most \d+ fit$/);
      await user.click(screen.getByRole('button', { name: 'Download the project' }));
      await waitFor(() => expect(downloads).toHaveLength(1));
      expect(downloads[0]?.name).toBe('Feather clip Cat Tower 0.4.3mf');
      expect(screen.queryByRole('button', { name: /^Take the part from/ })).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Feather clip' })).toHaveAttribute(
        'href',
        `/parts/${CLIP.id}`,
      );
    });

    it('takes the plate with only the part and lets another be chosen', async () => {
      const user = userEvent.setup();
      confirmed = named();
      paused = true;
      const history = openPart([WAND, giving(MOUSE, { [CLIP.id]: 1 })]);
      await user.click(await screen.findByRole('button', { name: 'Fill the bed' }));
      const from = await screen.findByRole('button', { name: /Take the part from/ });
      expect(from).toHaveTextContent('Laser mouse, version 3');
      await user.click(from);
      await user.click(await screen.findByRole('option', { name: /^Cat wand, version 3/ }));
      await waitFor(() => expect(history.location.pathname).toBe(`/plates/${WAND.id}/fill`));
      expect(await screen.findByRole('checkbox', { name: /^Wand handle/ })).not.toBeChecked();
      history.back();
      await waitFor(() => expect(history.location.pathname).toBe(`/parts/${CLIP.id}`));
    });

    it('says so when it cannot tell which object is the part', async () => {
      openPart([WAND], `/plates/${WAND.id}/fill?part=${CLIP.id}`);
      expect(
        await screen.findByText(/does not know which of these parts is “Feather clip”/),
      ).toBeInTheDocument();
      expect(screen.getByRole('textbox', { name: /^Clip/ })).toHaveValue('3');
    });

    it('forgets the part once the person chooses the parts, so that a reload keeps the choice', async () => {
      const user = userEvent.setup();
      confirmed = named();
      const history = openPart([WAND], `/plates/${WAND.id}/fill?part=${CLIP.id}`);
      await user.click(await screen.findByRole('checkbox', { name: /^Wand handle/ }));
      await waitFor(() => expect(history.location.search).toBe(''));
      expect(screen.getByRole('textbox', { name: /^Wand handle/ })).toHaveValue('1');
      expect(screen.getByRole('link', { name: 'Feather clip' })).toBeInTheDocument();
    });

    it('opens the search of the part on the server, and starts one in place of another', async () => {
      confirmed = named();
      rights = ['files.upload'];
      const clip = confirmed.findIndex(({ partId }) => partId === CLIP.id);
      const printers = [{ printerProfileId: TOWER.id, versionId: versionOf(WAND) }];
      const ask = { ...ASK, versionId: versionOf(WAND), printers, counts: [7], names: [] };
      const page = `/plates/${WAND.id}/fill?part=${CLIP.id}`;
      const own = { ...ask, groups: [{ items: [{ part: clip, count: 1 }] }] };
      farm.job = { ...jobOf(own, ENDED), state: 'ended' };
      openPart([WAND], page);
      expect(await screen.findByRole('checkbox', { name: '7' })).toBeChecked();
      cleanup();

      const both = { ...ask, groups: [{ items: [0, 1].map((part) => ({ part, count: 1 })) }] };
      farm.job = { ...jobOf(both, ENDED), state: 'ended' };
      openPart([WAND], page);
      expect(await screen.findByRole('checkbox', { name: /^Wand handle/ })).not.toBeChecked();
      expect(screen.queryByRole('checkbox', { name: '7' })).not.toBeInTheDocument();
    });

    it.each([
      ['no plate has it', giving(WAND, {}), 'No plate gives this part.'],
      [
        'its plate has no project',
        giving(plate('0005', 'Clips', TOWER.id, null), { [CLIP.id]: 1 }),
        'No plate with this part has a slicer project.',
      ],
      [
        'its plate has a project of no use',
        giving(plate('0006', 'Clips', TOWER.id, { plate: null, checked: true }), { [CLIP.id]: 1 }),
        'The farm cannot use the slicer projects of this part’s plates.',
      ],
    ])('the button is off with the reason when %s', async (_, only, reason) => {
      openPart([only]);
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Fill the bed' })).toHaveAccessibleDescription(
          reason,
        ),
      );
      expect(screen.getByRole('button', { name: 'Fill the bed' })).toBeDisabled();
    });
  });

  describe('a plate made for a bed', () => {
    const EMPTY_PLATE = {
      ...plate('0009', 'Cat wand ×5 – Cat Tower 0.4', TOWER.id),
      versions: [],
      currentVersionId: null,
      waitsForFile: true,
    };
    const openEmpty = () =>
      open(serve({}, [BRACKET, EMPTY_PLATE] as never), EMPTY_PLATE as never, '');
    const WAITS = {
      fileName: 'Cat wand Cat Tower 0.4',
      count: 5,
      objects: [
        { name: 'Handle & 100', count: 1, partId: HANDLE.id },
        { name: 'Clip & 101', count: 2, partId: CLIP.id },
        { name: 'Clip & 102', count: 1, partId: CLIP.id },
        { name: 'Bell', count: 1, partId: null },
      ],
      source: { plateId: BRACKET.id, plateName: 'Bracket' },
      project: { plate: 2, plates: 3, sizeBytes: 2_140_000 },
    };

    it('gives its project and says what goes on it and what to do', async () => {
      waitsFor = WAITS;
      rights = ['prints.start'];
      openEmpty();
      const button = await screen.findByRole('button', { name: 'Print' });
      expect(button).toHaveAccessibleDescription('Waiting for its file from OrcaSlicer.');
      const section = await screen.findByRole('region', { name: 'The bed to slice' });
      for (const part of ['Wand handle ×5', 'Feather clip ×15', 'Bell ×5']) {
        expect(await within(section).findByText(part)).toBeInTheDocument();
      }
      expect(within(section).getByText('Cat Tower 0.4')).toBeInTheDocument();
      const link = within(section).getByRole('link', { name: /^Download the project/ });
      expect(link).toHaveAttribute('href', `/api/plates/${EMPTY_PLATE.id}/project`);
      expect(link).toHaveAttribute('download', 'Cat wand Cat Tower 0.4.3mf');
      expect(within(section).getByText(/this plate’s is number 2 of 3/)).toBeInTheDocument();
      // Adding a file takes the rights to send and to link one.
      expect(
        within(section).queryByRole('button', { name: 'Add the sliced file' }),
      ).not.toBeInTheDocument();
    });

    it('without a project says so and leads to filling the bed again', async () => {
      waitsFor = { ...WAITS, project: null };
      openEmpty();
      const section = await screen.findByRole('region', { name: 'The bed to slice' });
      expect(
        await within(section).findByText(/The farm does not have the project/),
      ).toBeInTheDocument();
      expect(await within(section).findByText('Wand handle ×5')).toBeInTheDocument();
      expect(
        within(section).queryByRole('link', { name: /^Download the project/ }),
      ).not.toBeInTheDocument();
      expect(within(section).getByRole('link', { name: 'Fill the bed again' })).toHaveAttribute(
        'href',
        `/plates/${BRACKET.id}/fill`,
      );
    });

    it('says when the plate its parts came from is gone too', async () => {
      waitsFor = { ...WAITS, project: null, source: null };
      openEmpty();
      expect(await screen.findByText(/its parts came from is gone/)).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Fill the bed again' })).not.toBeInTheDocument();
    });
  });

  it('a version without a project turns the button off with the reason', async () => {
    const bare = plate('0003', 'Cat wand', TOWER.id, null);
    open(serve({}, [bare]), bare, '');
    const button = await screen.findByRole('button', { name: 'Fill the bed' });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription('This version has no slicer project.');
  });
});

it('the test project prints on 200 mm', () => {
  expect(SETTINGS.printable_area[2]).toBe('200x200');
});
