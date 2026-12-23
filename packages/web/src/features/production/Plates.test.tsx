import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { Me } from '../../app/api.ts';
import { fakeFetch, me, PRODUCTION_VIEWS, printerProfile, TEST_NOW } from '../../test/fixtures.ts';

const clock = new FakeClock(TEST_NOW);

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const HANDLE = '00000000-0000-4000-8000-00000000a001';
const MOUSE = '00000000-0000-4000-8000-00000000a002';
const MICE = '00000000-0000-4000-8000-00000000c001';
const WANDS = '00000000-0000-4000-8000-00000000c002';
const CAT_PRINTER = printerProfile({
  id: '00000000-0000-4000-8000-0000000000e1',
  name: 'Cat printer 220',
});
const KITTEN = printerProfile({
  id: '00000000-0000-4000-8000-0000000000e2',
  name: 'Kitten mini 150',
});
const BASIC = '00000000-0000-4000-8000-00000000d001';

const manager = me({
  username: 'tabby',
  permissions: ['printers.view', ...PRODUCTION_VIEWS, 'catalog.manage'],
});
const viewer = me({ username: 'tom', permissions: ['printers.view', ...PRODUCTION_VIEWS] });

const parts = [
  {
    id: HANDLE,
    name: 'Wand handle',
    archived: false,
    imageId: null,
    roles: [{ id: 'r-handle', name: '', position: 0 }],
  },
  {
    id: MOUSE,
    name: 'Laser mouse',
    archived: false,
    imageId: null,
    roles: [
      { id: 'r-body', name: 'body', position: 0 },
      { id: 'r-ears', name: 'ears', position: 1 },
    ],
  },
];

function version(
  number: number,
  options: {
    yields: Record<string, number>;
    slots: Array<[number, number]>;
    roles: Array<[string, string, number]>;
    hasFile: boolean;
    durationS: number;
    historyS?: number;
    repeats?: { passes: number | null };
    unmapped?: Array<[string, string]>;
    thumbnail?: boolean;
  },
) {
  return {
    id: `00000000-0000-4000-8000-0000000f000${number}`,
    number,
    createdAt: '2026-10-20T10:00:00Z',
    durationS: options.durationS,
    historyS: options.historyS ?? null,
    bedTempC: 60,
    repeats: options.repeats ?? null,
    yields: options.yields,
    slots: options.slots.map(([slot, grams]) => ({ slot, filamentProfileId: BASIC, grams })),
    roles: options.roles.map(([partId, roleId, slot]) => ({ partId, roleId, slot })),
    hasFile: options.hasFile,
    filesDeletedAt: null,
    unmapped: (options.unmapped ?? []).map(([partId, roleId]) => ({ partId, roleId })),
    thumbnailUrl:
      options.thumbnail === true
        ? `/api/plate-versions/00000000-0000-4000-8000-0000000f000${number}/files/thumbnail`
        : null,
  };
}

function plates() {
  return [
    {
      id: MICE,
      name: 'Laser mice',
      printerProfileId: CAT_PRINTER.id,
      requiredTags: ['enclosed'],
      archived: false,
      lastPrintedAt: '2026-11-03T08:00:00Z',
      versions: [
        version(1, {
          yields: { [MOUSE]: 1 },
          slots: [[1, 22]],
          roles: [[MOUSE, 'r-body', 1]],
          hasFile: true,
          durationS: 6600,
          repeats: { passes: 5 },
          unmapped: [[MOUSE, 'r-ears']],
        }),
        version(2, {
          yields: { [MOUSE]: 2 },
          slots: [
            [1, 40],
            [2, 11],
          ],
          roles: [
            [MOUSE, 'r-body', 1],
            [MOUSE, 'r-ears', 2],
          ],
          hasFile: true,
          durationS: 12300,
          historyS: 10680,
        }),
        version(3, {
          yields: { [MOUSE]: 2 },
          slots: [
            [1, 38],
            [2, 12],
          ],
          roles: [
            [MOUSE, 'r-body', 1],
            [MOUSE, 'r-ears', 2],
          ],
          hasFile: false,
          durationS: 12000,
          thumbnail: true,
        }),
      ],
    },
    {
      id: WANDS,
      name: 'Wand handles',
      printerProfileId: CAT_PRINTER.id,
      requiredTags: [],
      archived: false,
      lastPrintedAt: null,
      versions: [
        version(1, {
          yields: { [HANDLE]: 4 },
          slots: [[1, 80]],
          roles: [[HANDLE, 'r-handle', 1]],
          hasFile: true,
          durationS: 9000,
        }),
      ],
    },
  ];
}

const BELLS = '00000000-0000-4000-8000-00000000c003';

/** A plate for the second printer profile, so the list opens with folders. */
function kittenPlate() {
  return {
    id: BELLS,
    name: 'Bell balls',
    printerProfileId: KITTEN.id,
    requiredTags: [],
    archived: false,
    lastPrintedAt: null,
    versions: [
      version(1, {
        yields: { [HANDLE]: 8 },
        slots: [[1, 30]],
        roles: [[HANDLE, 'r-handle', 1]],
        hasFile: true,
        durationS: 1800,
      }),
    ],
  };
}

const SWEEP = '00000000-0000-4000-8000-00000000c004';

/** A service plate: a pass that cleans the bed, which gives no part. */
function sweepPlate() {
  return {
    ...kittenPlate(),
    id: SWEEP,
    name: 'Bed sweep',
    printerProfileId: CAT_PRINTER.id,
    service: true,
    versions: [
      version(1, { yields: {}, slots: [[1, 3]], roles: [], hasFile: true, durationS: 300 }),
    ],
  };
}

/** A plate as the server sends it: its current version is its newest one that can print. */
function withCurrent<
  P extends {
    versions: Array<{
      id: string;
      hasFile: boolean;
      durationS: number | null;
      bedTempC: number | null;
    }>;
  },
>(plate: P) {
  const current = plate.versions.findLast(
    (v) => v.hasFile && v.durationS !== null && v.bedTempC !== null,
  );
  return { ...plate, currentVersionId: current?.id ?? null };
}

function serve(
  user: Me = manager,
  options: {
    kitten?: boolean;
    orders?: unknown[];
    sweep?: boolean;
    rows?: unknown[];
    looped?: boolean;
  } = {},
) {
  let list: Array<
    | ReturnType<typeof plates>[number]
    | ReturnType<typeof kittenPlate>
    | ReturnType<typeof sweepPlate>
  > = [
    ...plates(),
    ...(options.kitten === true ? [kittenPlate()] : []),
    ...(options.sweep === true ? [sweepPlate()] : []),
  ].map((plate) => ({
    ...plate,
    clearsItself: false,
    ...(options.looped === true
      ? { versions: plate.versions.map((one) => ({ ...one, repeats: { passes: 5 } })) }
      : {}),
  })) as typeof list;
  const settings = {
    farm: { language: 'en', timeZone: 'UTC' },
    mine: {},
    effective: { language: 'en', timeZone: 'UTC' },
  };
  let links = [
    {
      id: '00000000-0000-4000-8000-00000000b001',
      projectName: 'Laser mouse',
      plateKey: '#1',
      madeByName: 'tabby',
      updatedAt: '2026-11-15T09:00:00.000Z',
    },
  ];
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === `/api/plates/${MICE}/slicer-links`) return { status: 200, body: links };
    if (path.startsWith('/api/plates/') && path.endsWith('/slicer-links')) {
      return { status: 200, body: [] };
    }
    if (path.startsWith('/api/slicer-plate-links/') && method === 'DELETE') {
      links = links.filter((link) => !path.endsWith(link.id));
      return { status: 204 };
    }
    if (path === '/api/settings') return { status: 200, body: settings };
    if (path === '/api/orders') return { status: 200, body: options.orders ?? [] };
    if (['/api/notifications', '/api/printers', '/api/places'].includes(path)) {
      return { status: 200, body: [] };
    }
    if (path === '/api/parts') return { status: 200, body: parts };
    if (path === '/api/printer-profiles') return { status: 200, body: [CAT_PRINTER, KITTEN] };
    if (path === '/api/filament-profiles') {
      return {
        status: 200,
        body: [
          {
            id: BASIC,
            name: 'Cat PLA Basic',
            printerProfileId: CAT_PRINTER.id,
            material: 'PLA',
            filamentIds: [],
          },
        ],
      };
    }
    if (path === '/api/plates' && method === 'GET')
      return { status: 200, body: list.map(withCurrent) };
    if (path.endsWith('/rows') && method === 'GET') {
      return { status: 200, body: options.rows ?? [] };
    }
    if (
      method === 'PATCH' &&
      (options.rows ?? []).length > 0 &&
      (body as { archived?: boolean; rows?: unknown }).archived === true &&
      (body as { rows?: unknown }).rows === undefined
    ) {
      return { status: 409, body: { error: 'Queue rows print it', code: 'plate_in_rows' } };
    }
    const one = /^\/api\/plates\/([^/]+)(\/printer-profile)?$/.exec(path);
    if (one !== null && method !== 'GET') {
      const change =
        one[2] === undefined
          ? (body as object)
          : { printerProfileId: (body as { printerProfileId: string }).printerProfileId };
      list = list.map((plate) => (plate.id === one[1] ? { ...plate, ...change } : plate));
      return { status: 200, body: list.find((plate) => plate.id === one[1]) };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderAt(path: string, fetch: typeof globalThis.fetch) {
  return render(
    <App fetch={fetch} clock={clock} history={createMemoryHistory({ initialEntries: [path] })} />,
  );
}

function writes(fetch: ReturnType<typeof serve>) {
  return fetch.calls.filter((call) => call.method !== 'GET');
}

describe('plate screens', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows plates of one printer profile as cards with their pictures, without folders', async () => {
    renderAt('/plates', serve());
    // The first render of the file loads the lazy page cold.
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Plates' }, { timeout: 10_000 }),
    ).toBeInTheDocument();
    const cards = await screen.findByRole('list', { name: 'Plates' });
    const mice = within(cards).getByRole('link', { name: /Laser mice/ });
    expect(mice.querySelector('img')).toHaveAttribute(
      'src',
      '/api/plate-versions/00000000-0000-4000-8000-0000000f0003/files/thumbnail',
    );
    expect(mice).toHaveTextContent('colour without a slot');
    expect(screen.queryByRole('list', { name: 'Printer profiles' })).toBeNull();
  });

  it('marks a service plate in the cards, the list and on its page', async () => {
    const user = userEvent.setup();
    renderAt('/plates', serve(manager, { sweep: true }));
    const cards = await screen.findByRole('list', { name: 'Plates' }, { timeout: 10_000 });
    expect(within(cards).getByRole('link', { name: /Bed sweep/ })).toHaveTextContent('Service');
    expect(within(cards).getByRole('link', { name: /Laser mice/ })).not.toHaveTextContent(
      'Service',
    );
    await user.click(screen.getByRole('radio', { name: 'List' }));
    const table = await screen.findByRole('table', { name: 'Plates' });
    expect(
      within(table)
        .getByRole('link', { name: /Bed sweep/ })
        .closest('tr'),
    ).toHaveTextContent('Service');
    await user.click(within(table).getByRole('link', { name: /Bed sweep/ }));
    await screen.findByRole('heading', { level: 1, name: 'Bed sweep' });
    expect(screen.getByText('Service', { selector: 'header *' })).toBeVisible();
  });

  it('the list view is a table with what plates yield, the time and the last print, and is remembered', async () => {
    const user = userEvent.setup();
    const shown = renderAt('/plates', serve());
    await user.click(await screen.findByRole('radio', { name: 'List' }));
    const table = await screen.findByRole('table', { name: 'Plates' });
    const mice = within(table)
      .getByRole('link', { name: /Laser mice/ })
      .closest('tr');
    expect(mice).toHaveTextContent('Laser mouse ×2');
    expect(mice).toHaveTextContent('PLA');
    // Version 3 has no file yet, so the time is version 2's, the current one: its real 2 h 58.
    expect(mice).toHaveTextContent('2 h 58');
    expect(mice).toHaveTextContent('Nov 3');
    expect(mice).toHaveTextContent('3');
    expect(mice).toHaveTextContent('does not say which slot prints a new colour');
    const wands = within(table)
      .getByRole('link', { name: /Wand handles/ })
      .closest('tr');
    expect(wands).toHaveTextContent('Wand handle ×4');
    expect(wands).toHaveTextContent('never');
    expect(wands).not.toHaveTextContent('does not say');
    shown.unmount();
    renderAt('/plates', serve());
    expect(await screen.findByRole('table', { name: 'Plates' })).toBeInTheDocument();
  });

  it('sorts by a header and by the sort menu', async () => {
    const user = userEvent.setup();
    renderAt('/plates', serve());
    await user.click(await screen.findByRole('radio', { name: 'List' }));
    const table = await screen.findByRole('table', { name: 'Plates' });
    const names = () =>
      within(table)
        .getAllByRole('link')
        .map((link) => link.textContent?.split(/(?=does)/)[0]);
    expect(names()).toEqual(['Laser mice', 'Wand handles']);
    await user.click(within(table).getByRole('button', { name: 'Print time' }));
    expect(names()).toEqual(['Wand handles', 'Laser mice']);
    await user.click(screen.getByRole('button', { name: /Sort/ }));
    await user.click(await screen.findByRole('option', { name: 'Last printed, newest first' }));
    expect(names()).toEqual(['Laser mice', 'Wand handles']);
  });

  it('several printer profiles make folders; a folder has a trail back and a search looks everywhere', async () => {
    const user = userEvent.setup();
    renderAt('/plates', serve(manager, { kitten: true }));
    const folders = await screen.findByRole('list', { name: 'Printer profiles' });
    const cat = within(folders).getByRole('link', { name: /Cat printer 220/ });
    expect(cat).toHaveTextContent('2 plates');
    expect(within(folders).getByRole('link', { name: /Kitten mini 150/ })).toHaveTextContent(
      '1 plate',
    );
    expect(screen.queryByRole('link', { name: /Laser mice/ })).toBeNull();
    await user.click(cat);
    const trail = await screen.findByRole('navigation', { name: 'Folder' });
    expect(within(trail).getByText('Cat printer 220')).toHaveAttribute('aria-current', 'page');
    const plates = screen.getByRole('list', { name: 'Plates' });
    expect(
      within(plates)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual([expect.stringContaining('Laser mice'), expect.stringContaining('Wand handles')]);
    await user.click(within(trail).getByRole('link', { name: 'Printer profiles' }));
    await user.type(await screen.findByRole('searchbox', { name: 'Search plates' }), 'bell');
    const found = await screen.findByRole('list', { name: 'Plates' });
    expect(within(found).getByRole('link', { name: /Bell balls/ })).toHaveTextContent(
      'Kitten mini 150',
    );
  });

  it('filters by what orders still need', async () => {
    const user = userEvent.setup();
    const orders = [
      { id: 'o1', name: 'Mice for the shop', state: 'active', demand: { [MOUSE]: 4 } },
    ];
    renderAt('/plates', serve(manager, { orders }));
    await screen.findByRole('link', { name: /Wand handles/ });
    await user.click(screen.getByRole('checkbox', { name: 'Needed by orders' }));
    await waitFor(() => expect(screen.queryByRole('link', { name: /Wand handles/ })).toBeNull());
    expect(screen.getByRole('link', { name: /Laser mice/ })).toBeInTheDocument();
  });

  it('a filter that finds nothing says so', async () => {
    const user = userEvent.setup();
    renderAt('/plates', serve());
    await user.type(await screen.findByRole('searchbox', { name: 'Search plates' }), 'scratching');
    expect(await screen.findByText('No plate fits these filters.')).toBeInTheDocument();
  });

  it('the plates page has no way to create a plate or a version', async () => {
    const list = renderAt('/plates', serve());
    await screen.findByRole('link', { name: /Laser mice/ });
    expect(screen.queryByRole('button', { name: /add|new|create|upload/i })).toBeNull();
    list.unmount();
    renderAt(`/plates/${MICE}`, serve());
    await screen.findByRole('heading', { level: 1, name: 'Laser mice' });
    // Each version opens its slicer settings; nothing makes a new one.
    expect(
      screen
        .queryAllByRole('button', { name: /new|create|upload|version/i })
        .filter(
          (button) => !/^Slicer settings of version/.test(button.getAttribute('aria-label') ?? ''),
        ),
    ).toEqual([]);
  });

  it('the version table shows slot, filament profile and grams and no colour', async () => {
    renderAt(`/plates/${MICE}`, serve());
    const table = await screen.findByRole('table', { name: 'Versions' });
    await within(table).findAllByText('Cat PLA Basic');
    const headers = within(table)
      .getAllByRole('columnheader')
      .map((cell) => cell.textContent);
    expect(headers).toEqual([
      'Version',
      'Yields',
      'Filament slots',
      'Time',
      'On printers',
      'Sent by',
      'File',
    ]);
    const rows = within(table).getAllByRole('row').slice(1);
    // Newest first.
    expect(rows[0]).toHaveTextContent('Version 3');
    expect(rows[0]).toHaveTextContent('newest');
    expect(rows[0]).toHaveTextContent('Slot 1');
    expect(rows[0]).toHaveTextContent('Cat PLA Basic');
    expect(rows[0]).toHaveTextContent('38 g');
    expect(rows[0]).toHaveTextContent('Slot 2');
    expect(rows[0]).toHaveTextContent('12 g');
    expect(rows[0]).toHaveTextContent('3 h 20');
    expect(rows[2]).toHaveTextContent('1 h 50');
    expect(table).not.toHaveTextContent(/colour|body|ears/i);
  });

  it('a version shows the time the farm counts with and marks where it comes from', async () => {
    renderAt(`/plates/${MICE}`, serve());
    const table = await screen.findByRole('table', { name: 'Versions' });
    const [newest, timed] = within(table).getAllByRole('row').slice(1);
    if (newest === undefined || timed === undefined) throw new Error('No rows');
    expect(timed).toHaveTextContent('2 h 58');
    expect(timed).not.toHaveTextContent('3 h 25');
    expect(within(timed).getByRole('button', { name: 'Time from finished prints' })).toBeVisible();
    expect(newest).toHaveTextContent('3 h 20');
    expect(within(newest).getByRole('button', { name: 'Time from the slicer' })).toBeVisible();
  });

  it('a version whose file repeats the plate says how often, beside the time of one pass', async () => {
    renderAt(`/plates/${MICE}`, serve());
    const table = await screen.findByRole('table', { name: 'Versions' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows[2]).toHaveTextContent('one pass, the file repeats 5 times');
    expect(rows[0]).not.toHaveTextContent('one pass');
  });

  it('a version without a file says it cannot print yet', async () => {
    renderAt(`/plates/${MICE}`, serve());
    const table = await screen.findByRole('table', { name: 'Versions' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent('No file: cannot print yet');
    expect(rows[1]).toHaveTextContent('File attached');
  });

  it('a plate whose part gained a colour says which versions the scheduler ignores', async () => {
    renderAt(`/plates/${MICE}`, serve());
    await screen.findByRole('table', { name: 'Versions' });
    expect(
      screen.getByText(
        'The part Laser mouse got a new colour, “ears”, after version 1. Version 1 does not say which slot prints it, so the scheduler ignores it. Versions 2 and 3 say it.',
      ),
    ).toBeInTheDocument();
  });

  it('a plate names its linked slicer plates; someone who confirms files removes one', async () => {
    const user = userEvent.setup();
    const fetch = serve(
      me({ username: 'mittens', permissions: [...manager.permissions, 'files.confirm'] }),
    );
    renderAt(`/plates/${MICE}`, fetch);
    expect(await screen.findByText('Linked slicer plates:')).toBeInTheDocument();
    expect(screen.getByText('plate 1 of Laser mouse')).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: 'Remove the link of plate 1 of Laser mouse' }),
    );
    await waitFor(() => expect(screen.queryByText('Linked slicer plates:')).toBeNull());
    expect(writes(fetch).filter((call) => call.method === 'DELETE')).toEqual([
      {
        method: 'DELETE',
        path: '/api/slicer-plate-links/00000000-0000-4000-8000-00000000b001',
        body: undefined,
      },
    ]);
  });

  it('a person who may not confirm files sees the links without a way to remove them', async () => {
    renderAt(`/plates/${MICE}`, serve());
    expect(await screen.findByText('plate 1 of Laser mouse')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Remove the link/ })).toBeNull();
  });

  it('tags change', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt(`/plates/${MICE}`, fetch);
    const tags = await screen.findByRole('group', { name: 'Tags a printer must have' });
    await user.click(within(tags).getByRole('button', { name: 'Add a tag' }));
    await user.type(within(tags).getByRole('textbox', { name: 'New tag' }), 'big-bed{Enter}');
    await waitFor(() =>
      expect(writes(fetch)).toEqual([
        {
          method: 'PATCH',
          path: `/api/plates/${MICE}`,
          body: { requiredTags: ['enclosed', 'big-bed'] },
        },
      ]),
    );
    await user.click(await within(tags).findByRole('button', { name: 'Remove the tag enclosed' }));
    await waitFor(() => expect(writes(fetch)).toHaveLength(2));
    expect(writes(fetch)[1]).toEqual({
      method: 'PATCH',
      path: `/api/plates/${MICE}`,
      body: { requiredTags: ['big-bed'] },
    });
    await waitFor(() => expect(tags).not.toHaveTextContent('enclosed'));
  });

  describe('whose file repeats it', () => {
    const TICK = { name: 'The code clears the plate itself' };

    it('has a tick for code that takes the parts off, off until someone ticks it', async () => {
      const user = userEvent.setup();
      const fetch = serve(manager, { looped: true });
      renderAt(`/plates/${MICE}`, fetch);
      const tick = await screen.findByRole('checkbox', TICK);
      expect(tick).not.toBeChecked();
      expect(tick).toHaveAccessibleDescription(
        'After the print the farm starts the next one with nobody there. When it is off, the plate waits for a person.',
      );
      await user.click(tick);
      await waitFor(() => expect(screen.getByRole('checkbox', TICK)).toBeChecked());
      expect(writes(fetch)).toEqual([
        { method: 'PATCH', path: `/api/plates/${MICE}`, body: { clearsItself: true } },
      ]);
    });

    it('shows the tick without letting someone who may not manage the catalog press it', async () => {
      renderAt(`/plates/${MICE}`, serve(viewer, { looped: true }));
      expect(await screen.findByRole('checkbox', TICK)).toBeDisabled();
    });

    it('is the only kind with the tick', async () => {
      renderAt(`/plates/${MICE}`, serve());
      await screen.findByRole('table', { name: 'Versions' });
      expect(screen.queryByRole('checkbox', TICK)).toBeNull();
    });
  });

  it('changing the printer profile asks first and names how many versions were sliced for the old one', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderAt(`/plates/${MICE}`, fetch);
    await screen.findByRole('table', { name: 'Versions' });
    await user.click(screen.getByRole('button', { name: /Printer profile/ }));
    await user.click(await screen.findByRole('option', { name: 'Kitten mini 150' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change the printer profile?' });
    expect(dialog).toHaveTextContent('Laser mice has 3 versions sliced for Cat printer 220');
    expect(writes(fetch)).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Change printer profile' }));
    await waitFor(() =>
      expect(writes(fetch)).toEqual([
        {
          method: 'PUT',
          path: `/api/plates/${MICE}/printer-profile`,
          body: { printerProfileId: KITTEN.id },
        },
      ]),
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Printer profile/ })).toHaveTextContent(
        'Kitten mini 150',
      ),
    );
  });

  it('archiving needs catalog.manage', async () => {
    const user = userEvent.setup();
    const asViewer = renderAt(`/plates/${MICE}`, serve(viewer));
    await screen.findByRole('table', { name: 'Versions' });
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add a tag' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Printer profile/ })).toBeNull();
    expect(screen.getByText('Cat printer 220')).toBeInTheDocument();
    asViewer.unmount();

    const fetch = serve();
    renderAt(`/plates/${MICE}`, fetch);
    await user.click(await screen.findByRole('button', { name: 'Archive' }));
    await waitFor(() =>
      expect(writes(fetch)).toEqual([
        { method: 'PATCH', path: `/api/plates/${MICE}`, body: { archived: true } },
      ]),
    );
  });

  it('archiving a plate that queue rows print asks what the rows do first', async () => {
    const user = userEvent.setup();
    const night = {
      row: {
        id: 'night-row',
        queueId: 'night',
        orderId: null,
        group: 1,
        position: 0,
        plateIds: [WANDS],
        targets: { [HANDLE]: 20 },
        rules: {},
        progress: { [HANDLE]: { target: 20, made: 8, printing: 0, left: 12 } },
        done: false,
      },
      queue: {
        id: 'night',
        owner: { kind: 'printer', id: 'whiskers' },
        preset: 'night',
        name: null,
      },
      ownerName: 'Whiskers',
    };
    const fetch = serve(manager, { kitten: true, rows: [night] });
    renderAt(`/plates/${WANDS}`, fetch);
    await user.click(await screen.findByRole('button', { name: 'Archive' }));
    const dialog = await screen.findByRole('dialog', { name: 'Archive Wand handles?' });
    expect(await within(dialog).findByText(/Night, Whiskers/)).toBeInTheDocument();
    expect(dialog).toHaveTextContent('12 left of 20');
    expect(dialog).toHaveTextContent('No other plate: the row leaves the queue.');
    await user.click(within(dialog).getByRole('radio', { name: /Replace it with another plate/ }));
    expect(dialog).not.toHaveTextContent('the row leaves the queue');
    expect(within(dialog).getByRole('button', { name: /Plate/ })).toHaveTextContent(
      'Bell balls · Kitten mini 150',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Archive' }));
    await waitFor(() =>
      expect(writes(fetch)).toEqual([
        { method: 'PATCH', path: `/api/plates/${WANDS}`, body: { archived: true } },
        {
          method: 'PATCH',
          path: `/api/plates/${WANDS}`,
          body: { archived: true, rows: { action: 'replace', plateId: BELLS } },
        },
      ]),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
