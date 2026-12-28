import { FakeClock } from '@plastic-barrel/core';
import { openProject } from '@plastic-barrel/nest';
import { SETTINGS, save } from '@plastic-barrel/nest/test/project-file';
import { box } from '@plastic-barrel/nest/test/shapes';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { unzipSync } from 'fflate';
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
import { layouts } from './layouts.ts';
import { archiveOf, Projects } from './projects.ts';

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
      write: async (requests) => {
        const files = projects.write(requests);
        return { files, archive: files.length > 1 ? archiveOf(files) : null };
      },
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
const MITTENS = printerProfile({ id: id('000e2'), name: 'Mittens 180' });
const EMPTY = printerProfile({ id: id('000e3'), name: 'Whiskers 300' });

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

const BRACKET = plate('0001', 'Bracket ×4', TOWER.id);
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

interface FillBody {
  versionId: string;
  projects: Array<{
    name: string;
    printerProfileId: string;
    objects: Array<{ name: string; count: number }>;
    counts: number[];
  }>;
}

/** What the page asked the farm for plates with. */
let asked: FillBody[];
/** The farm's answer to it; null for a refusal. */
let answer: ((body: FillBody) => object) | null;
/** The rights to make plates, for the person on the page. */
const MAKER = ['catalog.manage', 'files.confirm'];
let rights: string[];

function serve(files: Record<string, Uint8Array>, plates = [BRACKET, MOUSE]) {
  const json = fakeFetch((_method, path, body) => {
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
    if (path === '/api/printer-profiles') {
      return { status: 200, body: [TOWER, MITTENS, EMPTY] };
    }
    if (path === '/api/printer-models') {
      return { status: 200, body: [printerModel({ bed: rectangle(200, 200, 180) as never })] };
    }
    return { status: 404, body: { code: 'not_found', error: 'Not here' } };
  });
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://farm.cats');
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
  rights = [];
  downloads = [];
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
      ['Bracket ×1', 1],
      ['Bracket ×5', 5],
      ['Bracket ×9', 9],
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
    await user.click(await screen.findByRole('button', { name: 'Add a printer' }));
    const empty = screen.getByRole('menuitem', { name: 'Whiskers 300' });
    expect(empty).toHaveAttribute('aria-disabled', 'true');
    expect(empty).toHaveAccessibleDescription(/No project for this profile yet/);
    await user.click(screen.getByRole('menuitem', { name: 'Mittens 180' }));
    const row = await rowOf('Mittens');
    await within(row).findByText('At most 4 fit');
    expect(bedsIn(row)).toEqual(['×1', '×4']);
    await within(await rowOf('Cat Tower')).findByText('At most 9 fit');

    await user.click(screen.getByRole('button', { name: 'Download 2 projects' }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(downloads[0]?.name).toBe('Bracket.zip');
    const files = unzipSync(await bytesOf(0));
    expect(Object.keys(files)).toEqual(['Bracket Cat Tower 0.4.3mf', 'Bracket Mittens 180.3mf']);
    expect(openProject(files['Bracket Mittens 180.3mf'] as Uint8Array).settings.layer_height).toBe(
      '0.3',
    );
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
    expect(within(row).getByRole('heading', { name: /^Bracket Handle/ })).toBeInTheDocument();
    expect(within(row).getByRole('heading', { name: /^Bracket Clip/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download 2 projects' })).toBeEnabled();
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
    await user.click(screen.getByRole('link', { name: 'Bracket ×4' }));
    const dialog = await screen.findByRole('dialog', { name: 'Leave without the projects?' });
    await user.click(within(dialog).getByRole('button', { name: 'Stay' }));
    expect(history.location.pathname).toMatch(/fill$/);

    await user.click(screen.getByRole('button', { name: 'Download the project' }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    await user.click(screen.getByRole('link', { name: 'Bracket ×4' }));
    await waitFor(() => expect(history.location.pathname).not.toMatch(/fill$/));
  });

  describe('for someone who may make plates', () => {
    /** Names every project with a number, as the farm does when the name is taken. */
    const numbered = ({ projects }: FillBody) => ({
      projects: projects.map(({ name, counts }) => ({
        name: `${name} 2`,
        fileName: `${name} 2 Cat Tower 0.4`,
        beds: counts.map((count) => ({
          count,
          name: `${name} 2 ×${count}`,
          plateId: id(`d${String(count).padStart(4, '0')}`),
          plateName: `${name} 2 ×${count}`,
          made: count > 1,
        })),
      })),
    });

    it('creates the plates first and names the project as the farm says', async () => {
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
              name: 'Bracket',
              printerProfileId: TOWER.id,
              objects: [
                { name: 'Handle & 100', count: 1 },
                { name: 'Clip & 101', count: 3 },
              ],
              counts: [1, expect.any(Number)],
            },
          ],
        },
      ]);
      const most = asked[0]?.projects[0]?.counts[1];
      expect(downloads[0]?.name).toBe('Bracket 2 Cat Tower 0.4.3mf');
      expect(openProject(await bytesOf(0)).plates.map(({ name }) => name)).toEqual([
        'Bracket 2 ×1',
        `Bracket 2 ×${most}`,
      ]);
      expect(
        screen.getByText('1 plate was created on the farm. 1 bed goes to a plate that was there.'),
      ).toBeInTheDocument();
      expect(screen.getByRole('link', { name: `Bracket 2 ×${most}` })).toHaveAttribute(
        'href',
        expect.stringMatching(/^\/plates\//),
      );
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

  it.each([['catalog.manage'], ['files.confirm']])(
    'offers no plates to someone with only %s',
    async (right) => {
      rights = [right];
      open(serve({ [versionOf(BRACKET)]: bracket }));
      await rowOf('Cat Tower');
      expect(screen.getByRole('button', { name: /^Download/ })).toBeInTheDocument();
      expect(screen.queryByRole('radio')).not.toBeInTheDocument();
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

  it('a plate made for a bed says that it waits for its file', async () => {
    const empty = { ...BRACKET, versions: [], currentVersionId: null, waitsForFile: true };
    rights = ['prints.start'];
    open(serve({}, [empty] as never), BRACKET, '');
    const button = await screen.findByRole('button', { name: 'Print' });
    expect(button).toHaveAccessibleDescription('Waiting for its file from OrcaSlicer.');
    expect(screen.getByText(/that makes the first version/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Fill the bed' })).not.toBeInTheDocument();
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
