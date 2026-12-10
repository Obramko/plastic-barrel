import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeFetch, me, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { PrinterFileBrowser, type PrinterFileBrowserProps } from './PrinterFileBrowser.tsx';

const LUNA = '00000000-0000-4000-8000-00000000aaaa';
const TIGER = '00000000-0000-4000-8000-00000000eeee';
const PLATE = '00000000-0000-4000-8000-00000000bbbb';
const VERSION = '00000000-0000-4000-8000-00000000cccc';
const STAFF = ['files.upload', 'files.confirm', 'prints.start'];

function file(path: string, overrides: Record<string, unknown> = {}) {
  return {
    path,
    name: path.slice(path.lastIndexOf('/') + 1),
    sizeBytes: 3_200_000,
    modifiedAt: '2026-11-02T10:00:00.000Z',
    estimatedTimeS: 3600,
    slicer: 'OrcaSlicer',
    nozzleMm: 0.4,
    bedTempC: 60,
    recorded: null,
    adopted: false,
    wanted: null,
    thumbnailUrl: null,
    ...overrides,
  };
}

const ROOT = {
  dir: '',
  sharedFolder: null,
  folders: [
    { name: 'farm', managed: true },
    { name: 'Cat Café', managed: false },
  ],
  files: [
    file('cat-bell-x6.gcode', {
      thumbnailUrl: `/api/printers/${LUNA}/gcode-files/thumbnail?path=cat-bell-x6.gcode`,
    }),
    file('calibration-cube.gcode'),
  ],
};
const RECORDED = {
  versionId: VERSION,
  plateId: PLATE,
  plateName: 'Wand handles x4',
  versionNumber: 1,
};
const CAFE = {
  dir: 'Cat Café',
  sharedFolder: null,
  folders: [],
  files: [
    file('Cat Café/wand-handles.gcode', {
      recorded: RECORDED,
      adopted: true,
      wanted: 'farm/Cat Café/Wand handles x4 v1.gcode',
    }),
  ],
};

const SHARED = {
  owner: { id: TIGER, name: 'Tiger' },
  sharers: [
    { id: LUNA, name: 'Luna' },
    { id: '00000000-0000-4000-8000-00000000dddd', name: 'Socks' },
  ],
};

function open(
  options: {
    permissions?: string[];
    props?: Partial<PrinterFileBrowserProps>;
    root?: typeof ROOT | (Omit<typeof ROOT, 'sharedFolder'> & { sharedFolder: typeof SHARED });
    uploads?: object[];
  } = {},
) {
  let jobs: unknown[] = [];
  const fetch = fakeFetch((_method, path, body, query) => {
    if (path === '/api/auth/me') {
      return { status: 200, body: me({ permissions: options.permissions ?? STAFF }) };
    }
    if (path === `/api/printers/${LUNA}/gcode-files`) {
      return { status: 200, body: query.get('dir') === 'Cat Café' ? CAFE : (options.root ?? ROOT) };
    }
    if (path === `/api/printers/${LUNA}/gcode-files/pictures`) {
      return { status: 200, body: { urls: ['/pictures/one.png', '/pictures/two.png'] } };
    }
    if (path === `/api/printers/${LUNA}/gcode-files/import`) {
      const { paths } = body as { paths: string[] };
      jobs = paths.map((filePath, i) => ({
        id: `job-${i}`,
        path: filePath,
        state: 'done',
        result: { kind: 'waiting', upload: { id: `upload-${i}` } },
        error: null,
      }));
      return { status: 202, body: { jobs } };
    }
    if (path === '/api/imports') return { status: 200, body: jobs };
    if (path === `/api/printers/${LUNA}/gcode-files/move`) {
      return { status: 200, body: { path: 'farm/Cat Café/Wand handles x4 v1.gcode' } };
    }
    if (path === '/api/uploads') return { status: 200, body: options.uploads ?? [] };
    return { status: 404 };
  });
  const clock = new FakeClock(TEST_NOW);
  renderInApp(
    <PrinterFileBrowser printerId={LUNA} printerName="Luna" mode="manage" {...options.props} />,
    { fetch, clock },
  );
  return { fetch };
}

const row = (name: string) => screen.findByText(name).then((el) => el.closest('li') as HTMLElement);

beforeEach(() => {
  localStorage.clear();
});

describe('PrinterFileBrowser', () => {
  it('says that the folder is shared and which other printers have the same files', async () => {
    open({ root: { ...ROOT, sharedFolder: SHARED } });
    expect(
      await screen.findByText('Shared folder: the same files are on Tiger and Socks.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Read from Luna/)).not.toBeInTheDocument();
    expect(screen.getByText(/^Read at /)).toBeInTheDocument();
  });

  it('a folder of its own says nothing about sharing', async () => {
    open();
    await screen.findByText('cat-bell-x6.gcode');
    expect(screen.queryByText(/Shared folder/)).not.toBeInTheDocument();
  });

  it('a file imported through another printer of the folder waits here too', async () => {
    open({
      root: { ...ROOT, sharedFolder: SHARED },
      uploads: [{ sourcePrinterId: TIGER, sourcePath: 'calibration-cube.gcode' }],
    });
    const cube = await row('calibration-cube.gcode');
    expect(await within(cube).findByText('waits in Files that need attention')).toBeInTheDocument();
  });

  it('the breadcrumb leads back to gcodes', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: /Cat Café/ }));
    await screen.findByText('wand-handles.gcode');
    await user.click(screen.getByRole('link', { name: 'gcodes' }));
    expect(await screen.findByText('cat-bell-x6.gcode')).toBeInTheDocument();
  });

  it('Up a folder leaves the folder', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: /Cat Café/ }));
    await user.click(await screen.findByRole('button', { name: 'Up a folder' }));
    expect(await screen.findByText('cat-bell-x6.gcode')).toBeInTheDocument();
  });

  it("the manager's folder has its own icon and mark", async () => {
    open();
    const farm = await row('farm');
    expect(within(farm).getByText('the manager’s folder')).toBeInTheDocument();
    expect(farm.querySelector('[data-folder="managed"]')).not.toBeNull();
    expect((await row('Cat Café')).querySelector('[data-folder="managed"]')).toBeNull();
  });

  it('a folder’s card shows its pictures; the manager’s folder and a list ask for none', async () => {
    const user = userEvent.setup();
    const { fetch } = open();
    await screen.findByText('Cat Café');
    const asked = () =>
      fetch.calls.filter((call) => call.path.endsWith('/gcode-files/pictures')).length;
    expect(asked()).toBe(0);
    await user.click(await screen.findByRole('radio', { name: 'Cards' }));
    await waitFor(() =>
      expect(document.querySelectorAll('img[src^="/pictures/"]')).toHaveLength(2),
    );
    expect(asked()).toBe(1);
  });

  it('Cards is remembered after a reload', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('radio', { name: 'Cards' }));
    expect(localStorage.getItem('pb.printerFiles.view')).toBe('cards');
    document.body.innerHTML = '';
    open();
    expect(await screen.findByRole('radio', { name: 'Cards' })).toBeChecked();
  });

  describe('the order of the files', () => {
    const SORTED = {
      ...ROOT,
      files: [
        file('apron.gcode', { modifiedAt: '2026-11-01T10:00:00.000Z', estimatedTimeS: 600 }),
        file('whisker-comb.gcode', {
          modifiedAt: '2026-11-03T10:00:00.000Z',
          estimatedTimeS: 1800,
        }),
        file('bell.gcode', { modifiedAt: '2026-11-02T10:00:00.000Z', estimatedTimeS: 7200 }),
      ],
    };
    const shown = async () => {
      await screen.findByText('apron.gcode');
      return screen
        .getAllByText(/\.gcode$/)
        .map((el) => el.textContent)
        .filter((name) => SORTED.files.some((one) => one.name === name));
    };

    it('puts the newest first and keeps the folders above', async () => {
      open({ root: SORTED });
      expect(await shown()).toEqual(['whisker-comb.gcode', 'bell.gcode', 'apron.gcode']);
      expect(await screen.findByRole('radio', { name: 'Newest' })).toBeChecked();
      const items = screen.getAllByRole('listitem').map((item) => item.textContent ?? '');
      expect(items.findIndex((text) => text.includes('Cat Café'))).toBeLessThan(
        items.findIndex((text) => text.includes('whisker-comb.gcode')),
      );
    });

    it('sorts by name or print time and remembers the choice', async () => {
      const user = userEvent.setup();
      open({ root: SORTED });
      await user.click(await screen.findByRole('radio', { name: 'Name' }));
      expect(await shown()).toEqual(['apron.gcode', 'bell.gcode', 'whisker-comb.gcode']);
      await user.click(screen.getByRole('radio', { name: 'Print time' }));
      expect(await shown()).toEqual(['bell.gcode', 'whisker-comb.gcode', 'apron.gcode']);
      expect(localStorage.getItem('pb.printerFiles.sort')).toBe('time');
      document.body.innerHTML = '';
      open({ root: SORTED });
      expect(await screen.findByRole('radio', { name: 'Print time' })).toBeChecked();
    });

    it('a file says how long it prints', async () => {
      open({ root: SORTED });
      const line = await row('bell.gcode');
      expect(line).toHaveTextContent(/OrcaSlicer, Nov 2, 3.2 MB, 2 h 0 min/);
    });
  });

  it('the zoom opens the large picture and Escape closes it', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: 'Zoom cat-bell-x6.gcode' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('img', { name: 'cat-bell-x6.gcode' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('ticking two files and Import opens the dialog for the first', async () => {
    const user = userEvent.setup();
    const { fetch } = open();
    await user.click(await screen.findByRole('checkbox', { name: 'Import cat-bell-x6.gcode' }));
    await user.click(screen.getByRole('checkbox', { name: 'Import calibration-cube.gcode' }));
    await user.click(screen.getByRole('button', { name: 'Import 2 files' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: `/api/printers/${LUNA}/gcode-files/import`,
        body: { paths: ['cat-bell-x6.gcode', 'calibration-cube.gcode'], background: true },
      }),
    );
    await waitFor(() =>
      expect(fetch.calls.some((call) => call.path === '/api/uploads/upload-0')).toBe(true),
    );
  });

  it('an unlinked file offers Link to a plate and Print once', async () => {
    const user = userEvent.setup();
    const onPrintOnce = vi.fn();
    open({ props: { onPrintOnce } });
    const bell = await row('cat-bell-x6.gcode');
    expect(within(bell).getByText('not linked')).toBeInTheDocument();
    expect(within(bell).getByRole('button', { name: 'Link to a plate…' })).toBeInTheDocument();
    await user.click(within(bell).getByRole('button', { name: 'Print once' }));
    expect(onPrintOnce).toHaveBeenCalledWith({
      path: 'cat-bell-x6.gcode',
      sizeBytes: 3_200_000,
      modifiedAt: '2026-11-02T10:00:00.000Z',
    });
  });

  describe('while a file comes from the printer', () => {
    /** Answers the import only when told to, as a printer takes its time over a file. */
    function slowImport(props: Partial<PrinterFileBrowserProps> = {}) {
      const release = Promise.withResolvers<void>();
      let jobs: unknown[] = [];
      const answers = fakeFetch((_method, path, body, query) => {
        if (path === '/api/auth/me') return { status: 200, body: me({ permissions: STAFF }) };
        if (path === `/api/printers/${LUNA}/gcode-files`) {
          return { status: 200, body: query.get('dir') === 'Cat Café' ? CAFE : ROOT };
        }
        if (path === `/api/printers/${LUNA}/gcode-files/import`) {
          const { paths } = body as { paths: string[] };
          jobs = paths.map((p, i) => ({
            id: `job-${i}`,
            path: p,
            state: 'failed',
            result: null,
            error: 'not_found',
          }));
          return { status: 202, body: { jobs } };
        }
        if (path === '/api/imports') return { status: 200, body: jobs };
        if (path === '/api/uploads') return { status: 200, body: [] };
        return { status: 404 };
      });
      const imports = () => answers.calls.filter((call) => call.path.endsWith('/import'));
      const fetch = Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = input instanceof Request ? input.url : String(input);
          if (url.endsWith('/import')) await release.promise;
          return answers(input, init);
        },
        { calls: answers.calls },
      );
      renderInApp(
        <PrinterFileBrowser
          printerId={LUNA}
          printerName="Luna"
          mode="manage"
          onPrintOnce={() => {}}
          {...props}
        />,
        { fetch, clock: new FakeClock(TEST_NOW) },
      );
      return { release, imports };
    }

    const row = async (name: string) =>
      (await screen.findByText(name)).closest('li') as HTMLElement;

    it('Link goes busy at once and says what it does', async () => {
      const user = userEvent.setup();
      slowImport();
      const bell = await row('cat-bell-x6.gcode');
      await user.click(within(bell).getByRole('button', { name: 'Link to a plate…' }));
      expect(
        within(bell).getByRole('button', { name: /Fetching the file from Luna…/ }),
      ).toBeInTheDocument();
      expect(within(bell).getByRole('button', { name: 'Print once' })).toBeDisabled();
      expect(within(bell).getByRole('checkbox')).toBeDisabled();
    });

    it('a second press sends nothing, and no other Link starts meanwhile', async () => {
      const user = userEvent.setup();
      const { release, imports } = slowImport();
      const bell = await row('cat-bell-x6.gcode');
      const cube = await row('calibration-cube.gcode');
      await user.dblClick(within(bell).getByRole('button', { name: 'Link to a plate…' }));
      const other = within(cube).getByRole('button', { name: 'Link to a plate…' });
      expect(other).toBeDisabled();
      expect(within(cube).getByRole('button', { name: 'Print once' })).toBeEnabled();
      await user.click(other);
      release.resolve();
      expect(
        await screen.findByText('cat-bell-x6.gcode is no longer on Luna.'),
      ).toBeInTheDocument();
      expect(imports()).toHaveLength(1);
    });

    it('the row is free again when the printer answers', async () => {
      const user = userEvent.setup();
      const { release } = slowImport();
      const bell = await row('cat-bell-x6.gcode');
      await user.click(within(bell).getByRole('button', { name: 'Link to a plate…' }));
      release.resolve();
      expect(await within(bell).findByRole('button', { name: 'Link to a plate…' })).toBeEnabled();
      expect(within(bell).getByRole('button', { name: 'Print once' })).toBeEnabled();
    });

    it('Link on a ticked file leaves the Import button alone', async () => {
      const user = userEvent.setup();
      slowImport();
      const bell = await row('cat-bell-x6.gcode');
      await user.click(within(bell).getByRole('checkbox'));
      await user.click(screen.getByRole('checkbox', { name: 'Import calibration-cube.gcode' }));
      await user.click(within(bell).getByRole('button', { name: 'Link to a plate…' }));
      expect(screen.getByRole('button', { name: 'Import 2 files' })).toBeDisabled();
    });

    it('Import stays busy after a move to another folder', async () => {
      const user = userEvent.setup();
      slowImport({ mode: 'import' });
      await user.click(await screen.findByRole('checkbox', { name: 'Import cat-bell-x6.gcode' }));
      await user.click(screen.getByRole('button', { name: 'Import 1 file' }));
      await user.click(screen.getByRole('button', { name: /Cat Café/ }));
      expect(
        screen.getByRole('button', { name: /Fetching the file from Luna…/ }),
      ).toBeInTheDocument();
    });

    it('Import says how many files are coming', async () => {
      const user = userEvent.setup();
      slowImport({ mode: 'import' });
      await user.click(await screen.findByRole('checkbox', { name: 'Import cat-bell-x6.gcode' }));
      await user.click(screen.getByRole('checkbox', { name: 'Import calibration-cube.gcode' }));
      await user.click(screen.getByRole('button', { name: 'Import 2 files' }));
      expect(
        screen.getByRole('button', { name: /Fetching 2 files from Luna…/ }),
      ).toBeInTheDocument();
      expect(screen.getByRole('checkbox', { name: 'Import cat-bell-x6.gcode' })).toBeDisabled();
    });
  });

  it('a recorded file in pick mode chooses its plate', async () => {
    const user = userEvent.setup();
    const onChoosePlate = vi.fn();
    open({ props: { mode: 'pick', onChoosePlate } });
    await user.click(await screen.findByRole('button', { name: /Cat Café/ }));
    await user.click(await screen.findByRole('button', { name: /Wand handles x4, v1/ }));
    expect(onChoosePlate).toHaveBeenCalledWith(PLATE);
  });

  it('a misplaced file shows the wanted path with Move and Copy there', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: /Cat Café/ }));
    const wand = await row('wand-handles.gcode');
    expect(wand).toHaveTextContent('Not where the manager would put it:');
    expect(wand).toHaveTextContent('farm/Cat Café/Wand handles x4 v1.gcode');
    expect(within(wand).getByRole('button', { name: 'Copy there' })).toBeInTheDocument();
    expect(within(wand).getByRole('button', { name: 'Move' })).toBeInTheDocument();
  });

  it('Move asks first', async () => {
    const user = userEvent.setup();
    const { fetch } = open();
    await user.click(await screen.findByRole('button', { name: /Cat Café/ }));
    const wand = await row('wand-handles.gcode');
    await user.click(within(wand).getByRole('button', { name: 'Move' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Prints started from Luna’s screen');
    expect(fetch.calls.some((call) => call.path.endsWith('/move'))).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Move' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: `/api/printers/${LUNA}/gcode-files/move`,
        body: { path: 'Cat Café/wand-handles.gcode' },
      }),
    );
  });

  it('a viewer sees no Import, Move, Link to a plate or Print once', async () => {
    const user = userEvent.setup();
    open({ permissions: [], props: { onPrintOnce: vi.fn() } });
    await screen.findByText('cat-bell-x6.gcode');
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Link to a plate…' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Print once' })).toBeNull();
    await user.click(screen.getByRole('button', { name: /Cat Café/ }));
    await screen.findByText('wand-handles.gcode');
    expect(screen.queryByRole('button', { name: 'Move' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy there' })).toBeNull();
  });
});
