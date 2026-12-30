import { DEFAULT_SETTINGS, FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { Place, PrinterView } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import {
  cell,
  fakeFetch,
  me,
  place,
  printer,
  printerModel,
  printerProfile,
  printing,
  printRun,
  TEST_NOW,
} from '../../test/fixtures.ts';
import type { PrintRun } from '../printing/queries.ts';
import type { Decision } from '../scheduler/queries.ts';

const clock = new FakeClock(TEST_NOW);
const MIN = 60_000;

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

/** Makes the app see a computer (the `desk` breakpoint and wider) or a phone. */
function stubDevice(device: 'computer' | 'phone') {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: device === 'computer',
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
}

const SHELF_ID = '00000000-0000-4000-8000-0000000000c5';
const tower = place();
const shelf = place({
  id: SHELF_ID,
  name: 'Scratching post shelf',
  kind: 'table',
  rows: 1,
  columns: 3,
});

function onShelf(column: number): PrinterView['place'] {
  return { id: SHELF_ID, name: shelf.name, row: 0, column };
}

const profile = printerProfile();
const model = printerModel({ name: 'Pounce 300' });

const patches = printing({
  id: '00000000-0000-4000-8000-000000000021',
  name: 'Patches',
  place: cell(0, 0),
  profileId: profile.id,
});
/** Paused at 64 % with its filament sensor on and empty. */
const biscuit = (() => {
  const base = printer({
    id: '00000000-0000-4000-8000-000000000022',
    name: 'Biscuit',
    place: cell(0, 1),
    state: 'paused',
    waitingSince: new Date(TEST_NOW.getTime() - 8 * MIN).toISOString(),
  });
  return {
    ...base,
    snapshot: {
      ...base.snapshot,
      job: {
        ...base.snapshot.job,
        state: 'paused',
        filename: 'feather-clip.gcode',
        progress: 0.64,
      },
      filamentSensors: [
        { name: 'runout', kind: 'switch' as const, enabled: true, filamentDetected: false },
      ],
    },
  };
})();
const mochi = printer({
  id: '00000000-0000-4000-8000-000000000023',
  name: 'Mochi',
  place: cell(1, 0),
  needsCheck: { reason: 'print_failed' },
  waitingSince: new Date(TEST_NOW.getTime() - 3 * MIN).toISOString(),
});
const ginger = printer({
  id: '00000000-0000-4000-8000-000000000024',
  name: 'Ginger',
  place: onShelf(0),
});
const loki = printer({
  id: '00000000-0000-4000-8000-000000000025',
  name: 'Loki',
  place: null,
  state: 'offline',
});
const all = [patches, biscuit, mochi, ginger, loki];

type Spool = NonNullable<PrinterView['spool']>;

/** A Spoolman spool, whose colour the API carries as the raw hex code. */
function spoolmanSpool(id: string, filamentId: string, material: string, hex: string): Spool {
  return {
    id,
    filamentId,
    material,
    colour: hex,
    remainingG: 640,
    spoolmanG: 640,
    correction: null,
    initialG: 1000,
    source: 'spoolman',
    filamentName: null,
    vendor: null,
    multiColourHexes: null,
    multiColourKind: null,
    comment: null,
  };
}

function serve(
  options: {
    printers?: PrinterView[];
    places?: Place[];
    settings?: Record<string, unknown>;
    runs?: PrintRun[];
    decisions?: Decision[];
  } = {},
) {
  const farm: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  let mine: Record<string, unknown> = { ...options.settings };
  const body = () => ({ farm, mine, effective: { ...farm, ...mine } });
  return fakeFetch((method, path, sent, query) => {
    if (path === '/api/auth/me') return { status: 200, body: me() };
    if (path === '/api/print-runs') {
      return { status: 200, body: query.get('open') === 'true' ? (options.runs ?? []) : [] };
    }
    if (path === '/api/scheduler/decisions' && options.decisions !== undefined) {
      return { status: 200, body: { mode: 'on', at: null, decisions: options.decisions } };
    }
    if (path === '/api/printers') return { status: 200, body: options.printers ?? all };
    if (path === '/api/places') return { status: 200, body: options.places ?? [tower, shelf] };
    if (path === '/api/printer-models') return { status: 200, body: [model] };
    if (path === '/api/printer-profiles') return { status: 200, body: [profile] };
    if (path === '/api/settings') return { status: 200, body: body() };
    if (path === '/api/named-colours') {
      return {
        status: 200,
        body: [
          {
            id: '00000000-0000-4000-8000-0000000000c1',
            name: 'Ginger orange',
            hex: '#e07020',
            filamentIds: ['ginger'],
          },
        ],
      };
    }
    if (method === 'PUT' && path === '/api/settings/mine') {
      mine = { ...mine, ...(sent as Record<string, unknown>) };
      return { status: 200, body: body() };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderFarm(fetch: typeof globalThis.fetch) {
  return render(
    <App fetch={fetch} clock={clock} history={createMemoryHistory({ initialEntries: ['/'] })} />,
  );
}

async function places() {
  return screen.findByRole('region', { name: 'Places' });
}

describe('farm page: how printers are shown (spec 4.1.10)', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
    stubDevice('computer');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows cards by default, with the style button beside the heading', async () => {
    renderFarm(serve());
    const section = await places();
    const button = await within(section).findByRole('button', { name: /^Cards/ });
    expect(button).toHaveAttribute('aria-haspopup', 'true');
    expect(within(section).getByRole('region', { name: 'Cat tower' })).toBeInTheDocument();
    expect(section.querySelector('[data-style="cards"]')).not.toBeNull();
  });

  it('switches the style from the menu and keeps it as my own for a computer', async () => {
    const fetch = serve();
    renderFarm(fetch);
    const user = userEvent.setup();
    const section = await places();
    await user.click(await within(section).findByRole('button', { name: /^Cards/ }));
    const menu = await screen.findByRole('menu');
    expect(screen.getByText('Your view on a computer')).toBeInTheDocument();
    const items = within(menu).getAllByRole('menuitemradio');
    expect(items.map((item) => item.querySelector('[slot="label"]')?.textContent)).toEqual([
      'Cards',
      'Large cards',
      'Small cards',
      'Table by place',
      'One table',
      'Tall table',
      'Cameras',
    ]);
    expect(items[0]).toHaveAttribute('aria-checked', 'true');
    await user.click(within(menu).getByRole('menuitemradio', { name: /^Small cards/ }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/mine',
        body: { displayStyleComputer: 'small' },
      }),
    );
    expect(await within(section).findByRole('button', { name: /^Small cards/ })).toBeVisible();
    expect(section.querySelector('[data-style="small"]')).not.toBeNull();
  });

  it('keeps a phone’s choice apart from the computer’s', async () => {
    stubDevice('phone');
    const fetch = serve({ settings: { displayStyleComputer: 'table' } });
    renderFarm(fetch);
    const user = userEvent.setup();
    const section = await places();
    await user.click(await within(section).findByRole('button', { name: /^Cards/ }));
    expect(await screen.findByText('Your view on a phone')).toBeInTheDocument();
    await user.click(screen.getByRole('menuitemradio', { name: /^Large cards/ }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/mine',
        body: { displayStylePhone: 'large' },
      }),
    );
  });

  it('shows large cards with the model, the whole state, the progress and the file', async () => {
    renderFarm(serve({ settings: { displayStyleComputer: 'large' } }));
    const section = await places();
    const card = await within(section).findByRole('link', { name: 'Patches' });
    await waitFor(() => expect(card).toHaveTextContent('Pounce 300'));
    expect(card).toHaveTextContent('Printing');
    expect(card).toHaveTextContent('62% · 23:52');
    expect(card).toHaveTextContent('laser-mouse_x6.gcode');
    const paused = within(section).getByRole('link', { name: 'Biscuit' });
    expect(paused).toHaveTextContent('No filament');
    expect(paused).toHaveTextContent('64%');
    expect(paused).toHaveTextContent('feather-clip.gcode');
    expect(within(section).getByRole('link', { name: 'Mochi' })).toHaveTextContent('Print failed');
  });

  it('shows a camera tile per printer, place by place, in the order of the cells', async () => {
    const cam = {
      name: 'Whisker cam',
      enabled: true,
      service: 'mjpegstreamer',
      streamFormat: 'mjpeg' as const,
      streamUrl: 'http://patches.local/webcam/?action=stream',
      snapshotUrl: null,
      rotation: 0 as const,
      flipHorizontal: false,
      flipVertical: false,
      aspectRatio: null,
    };
    const withCamera = { ...patches, cameras: [cam], cameraAccess: 'direct' as const };
    const hidden = {
      ...biscuit,
      cameras: [{ ...cam, name: 'Tail cam' }],
      hiddenCameras: ['Tail cam'],
    };
    renderFarm(
      serve({
        printers: [mochi, hidden, withCamera, ginger, loki],
        settings: { displayStyleComputer: 'cameras' },
      }),
    );
    const section = await places();
    const tower = await within(section).findByRole('region', { name: 'Cat tower' });
    expect(section.querySelector('[data-style="cameras"]')).not.toBeNull();
    const tiles = within(tower).getAllByRole('link');
    expect(tiles.map((tile) => tile.textContent)).toEqual([
      expect.stringContaining('Patches'),
      expect.stringContaining('Biscuit'),
      expect.stringContaining('Mochi'),
    ]);
    const card = within(tower).getByRole('link', { name: 'Patches' });
    expect(within(card).getByRole('img', { name: 'Whisker cam' })).toHaveAttribute(
      'src',
      'http://patches.local/webcam/?action=stream',
    );
    expect(card).toHaveTextContent('Printing');
    expect(card).toHaveTextContent('62% · 23:52');
    expect(card).toHaveTextContent('laser-mouse_x6.gcode');
    expect(within(tower).getByRole('link', { name: 'Biscuit' })).toHaveTextContent(
      'The cameras are hidden in the printer settings.',
    );
    expect(within(tower).getByRole('link', { name: 'Mochi' })).toHaveTextContent(
      'The printer lists no camera.',
    );
    expect(within(section).getByRole('region', { name: 'Unplaced' })).toHaveTextContent('Loki');
  });

  it('names the plate instead of the file on large cards and in the table, a start included', async () => {
    const runs = [
      printRun({ printerId: patches.id }),
      printRun({
        id: 'run-2',
        printerId: ginger.id,
        state: 'waiting_for_power',
        plate: { id: 'p2', name: 'Wand handles x4', versionNumber: 1 },
      }),
    ];
    const { unmount } = renderFarm(serve({ settings: { displayStyleComputer: 'large' }, runs }));
    const section = await places();
    const card = await within(section).findByRole('link', { name: 'Patches' });
    await waitFor(() => expect(card).toHaveTextContent('Laser mice'));
    expect(card).not.toHaveTextContent('laser-mouse_x6.gcode');
    const starting = within(section).getByRole('link', { name: 'Ginger' });
    expect(starting).toHaveTextContent('Waiting for power');
    expect(starting).toHaveTextContent('Wand handles x4');
    unmount();

    renderFarm(serve({ settings: { displayStyleComputer: 'table' }, runs }));
    const table = await within(await places()).findByRole('table');
    await waitFor(() =>
      expect(within(table).getByRole('row', { name: /Ginger/ })).toHaveTextContent(
        'Wand handles x4',
      ),
    );
  });

  it('shows small cards with the full state as the name and the tooltip', async () => {
    renderFarm(serve({ settings: { displayStyleComputer: 'small' } }));
    const section = await places();
    const card = await within(section).findByRole('link', {
      name: 'Patches: Printing, 62%, ends at 23:52',
    });
    expect(card).toHaveAttribute('title', 'Patches: Printing, 62%, ends at 23:52');
    expect(card.querySelector('img')).toBeNull();
    expect(
      within(section).getByRole('link', { name: 'Biscuit: Paused, no filament' }),
    ).toBeInTheDocument();
  });

  it.each([
    ['computer', 'large'],
    ['computer', 'cameras'],
    ['computer', 'small'],
    ['computer', 'table'],
    ['computer', 'tallTable'],
    ['phone', 'table'],
  ] as const)(
    'marks what the filament sensor sees on a %s in the style %s',
    async (device, style) => {
      stubDevice(device);
      const snapshot = {
        ...ginger.snapshot,
        filamentSensors: [
          { name: 'runout', kind: 'switch' as const, enabled: true, filamentDetected: true },
        ],
      };
      const key = device === 'phone' ? 'displayStylePhone' : 'displayStyleComputer';
      renderFarm(serve({ printers: [{ ...ginger, snapshot }], settings: { [key]: style } }));
      expect(await within(await places()).findByTitle('Filament present')).toBeInTheDocument();
    },
  );

  it('says what the filament sensor sees in a small card’s name', async () => {
    const snapshot = {
      ...ginger.snapshot,
      filamentSensors: [
        { name: 'runout', kind: 'switch' as const, enabled: true, filamentDetected: true },
      ],
    };
    renderFarm(
      serve({ printers: [{ ...ginger, snapshot }], settings: { displayStyleComputer: 'small' } }),
    );
    expect(
      await screen.findByRole('link', { name: 'Ginger: Idle. Filament present' }),
    ).toBeInTheDocument();
  });

  it('explains the small cards’ icons in a legend that dims the states nobody is in', async () => {
    renderFarm(serve({ settings: { displayStyleComputer: 'small' } }));
    const section = await places();
    const legend = await within(section).findByRole('list', { name: 'Icons' });
    const entries = within(legend).getAllByRole('listitem');
    expect(entries.map((entry) => entry.textContent)).toEqual([
      'Printing',
      'Heating, none on this page',
      'Heaters on, no print, none on this page',
      'Measuring the bed, none on this page',
      'Cooling, none on this page',
      'Finished, clear the plate, none on this page',
      'Paused',
      'No filament',
      'Needs a check',
      'Open warnings, none on this page',
      'Past estimate, none on this page',
      'Klipper error, none on this page',
      'Out of service, none on this page',
      'Offline',
      'Idle',
    ]);
    expect(entries[4]).toHaveAttribute('data-dimmed', 'true');
    expect(entries[0]).not.toHaveAttribute('data-dimmed');
  });

  it('draws one table per place, in the order of the cells, without sorting', async () => {
    renderFarm(serve({ settings: { displayStyleComputer: 'tablePlaces' } }));
    const section = await places();
    const rack = await within(section).findByRole('table', { name: 'Cat tower' });
    expect(
      within(rack)
        .getAllByRole('columnheader')
        .map((header) => header.textContent),
    ).toEqual(['Printer', 'Cell', 'State', 'Progress', 'Ends', 'Plate']);
    expect(within(rack).queryByRole('button')).toBeNull();
    const names = within(rack)
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getByRole('link').textContent);
    expect(names).toEqual(['Patches', 'Biscuit', 'Mochi']);
    expect(within(rack).getAllByRole('row')[1]).toHaveTextContent('A1');
    const tables = within(section).getAllByRole('table');
    expect(tables.map((table) => table.getAttribute('aria-label'))).toEqual([
      'Cat tower',
      'Scratching post shelf',
      'Unplaced',
    ]);
  });

  it('sorts one table by name, and by any column I press, and remembers it', async () => {
    const fetch = serve({ settings: { displayStyleComputer: 'table' } });
    renderFarm(fetch);
    const user = userEvent.setup();
    const section = await places();
    const table = await within(section).findByRole('table');
    const order = () =>
      within(table)
        .getAllByRole('row')
        .slice(1)
        .map((row) => within(row).getByRole('link').textContent);
    expect(order()).toEqual(['Biscuit', 'Ginger', 'Loki', 'Mochi', 'Patches']);
    const printerHeader = within(table).getByRole('columnheader', { name: /Printer/ });
    expect(printerHeader).toHaveAttribute('aria-sort', 'ascending');
    expect(within(table).getAllByRole('row')[1]).toHaveTextContent('Cat tower A2');
    expect(within(table).getByRole('row', { name: /Loki/ })).toHaveTextContent('Unplaced');

    await user.click(within(printerHeader).getByRole('button'));
    expect(order()).toEqual(['Patches', 'Mochi', 'Loki', 'Ginger', 'Biscuit']);
    expect(printerHeader).toHaveAttribute('aria-sort', 'descending');
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/mine',
        body: { displaySortComputer: 'name:desc' },
      }),
    );
    const fileHeader = within(table).getByRole('columnheader', { name: /Plate/ });
    await user.click(within(fileHeader).getByRole('button'));
    expect(fileHeader).toHaveAttribute('aria-sort', 'ascending');
    expect(printerHeader).not.toHaveAttribute('aria-sort');
    expect(order().slice(0, 2)).toEqual(['Biscuit', 'Patches']);
  });

  it('shows the tall table: a large picture of the plate or the printer, and the spool', async () => {
    const onBed = {
      ...patches,
      photo: { id: 'patches-photo', inherited: false },
      spool: {
        id: null,
        filamentId: null,
        material: 'PLA',
        colour: 'orange',
        remainingG: 620,
        spoolmanG: null,
        correction: null,
        initialG: 1000,
        source: 'manual' as const,

        filamentName: null,
        vendor: null,
        multiColourHexes: null,
        multiColourKind: null,
        comment: null,
      },
      snapshot: {
        ...patches.snapshot,
        job: { ...patches.snapshot.job, thumbnail: { modifiedS: 1794700000 } },
      },
    };
    const idle = { ...ginger, photo: { id: 'ginger-photo', inherited: true } };
    const fetch = serve({
      printers: [onBed, idle],
      settings: { displayStyleComputer: 'tallTable' },
    });
    renderFarm(fetch);
    const table = await within(await places()).findByRole('table');
    expect(within(table).getByRole('columnheader', { name: /Spool/ })).toBeInTheDocument();
    // The farm page scrolls a table that does not fit; only a kiosk's drops columns.
    expect(table.querySelector('[data-narrow-drop]')).toBeNull();
    const pictureOf = (name: string) =>
      within(table)
        .getByRole('row', { name: new RegExp(name) })
        .querySelector('img');
    expect(pictureOf('Patches')?.getAttribute('src')).toContain('/gcode-files/thumbnail?path=');
    expect(pictureOf('Patches')).toHaveClass('size-24');
    expect(pictureOf('Ginger')?.getAttribute('src')).toContain('ginger-photo');
    expect(within(table).getByRole('row', { name: /Patches/ })).toHaveTextContent('PLA, orange');
    expect(within(table).getByRole('row', { name: /Patches/ })).toHaveTextContent('620 g');
    // It sorts like one table.
    expect(within(table).getByRole('columnheader', { name: /Printer/ })).toHaveAttribute(
      'aria-sort',
      'ascending',
    );
  });

  it.each([
    ['large', 'link'],
    ['tallTable', 'row'],
  ] as const)(
    'shows the plate a start pre-heats for in the %s style, not the photo',
    async (style, role) => {
      const heating = {
        ...ginger,
        state: 'heating' as const,
        photo: { id: 'ginger-photo', inherited: false },
      };
      const runs = [
        printRun({
          printerId: ginger.id,
          state: 'preheating',
          versionId: 'version-body',
          plate: { id: 'plate-body', name: 'Cat wand body', versionNumber: 3 },
        }),
      ];
      renderFarm(serve({ printers: [heating], settings: { displayStyleComputer: style }, runs }));
      const shown = await within(await places()).findByRole(role, { name: /Ginger/ });
      await waitFor(() =>
        expect(shown.querySelector('img')?.getAttribute('src')).toBe(
          '/api/plate-versions/version-body/files/thumbnail',
        ),
      );
      expect(shown).toHaveTextContent('Cat wand body');
    },
  );

  it('names the spool colour in the tall table the way the farm names it, never as its code', async () => {
    const fetch = serve({
      printers: [
        { ...patches, spool: spoolmanSpool('42', 'ginger', 'PETG', 'E07020') },
        { ...biscuit, spool: spoolmanSpool('43', 'plain', 'PLA', '000000') },
        {
          ...mochi,
          spool: {
            id: null,
            filamentId: null,
            material: 'ASA',
            colour: 'Cream',
            remainingG: 880,
            spoolmanG: null,
            correction: null,
            initialG: 1000,
            source: 'manual' as const,
            filamentName: null,
            vendor: null,
            multiColourHexes: null,
            multiColourKind: null,
            comment: null,
          },
        },
      ],
      settings: { displayStyleComputer: 'tallTable' },
    });
    renderFarm(fetch);
    const table = await within(await places()).findByRole('table');
    const spoolOf = (name: string) =>
      within(table)
        .getByRole('row', { name: new RegExp(name) })
        .querySelector('td:last-child');
    await waitFor(() => expect(spoolOf('Patches')).toHaveTextContent('PETG, Ginger orange'));
    expect(spoolOf('Mochi')).toHaveTextContent('ASA, Cream');
    expect(spoolOf('Biscuit')).toHaveTextContent(/^PLA\d/);
    expect(table).not.toHaveTextContent('E07020');
    expect(table).not.toHaveTextContent('000000');
  });

  it('loads no Spoolman filaments while no printer holds a Spoolman spool', async () => {
    const fetch = serve({ printers: all, settings: { displayStyleComputer: 'tallTable' } });
    renderFarm(fetch);
    await within(await places()).findByRole('table');
    expect(fetch.calls.map((call) => call.path)).not.toContain('/api/spoolman/filaments');
  });

  it('says under the end time when the spool may run out, in a table and on large cards', async () => {
    const end = new Date(TEST_NOW.getTime() + 60 * MIN).toISOString();
    const runningOut = {
      ...patches,
      endsAt: end,
      spoolRunout: {
        from: new Date(TEST_NOW.getTime() + 20 * MIN).toISOString(),
        to: new Date(TEST_NOW.getTime() + 35 * MIN).toISOString(),
        untilEnd: false,
        tool: null,
        likely: null,
      },
    };
    const table = serve({ printers: [runningOut], settings: { displayStyleComputer: 'table' } });
    const { unmount } = renderFarm(table);
    const row = within(await within(await places()).findByRole('table')).getByRole('row', {
      name: /Patches/,
    });
    expect(row).toHaveTextContent(/spool \d\d:\d\d–\d\d:\d\d/);
    unmount();
    renderFarm(serve({ printers: [runningOut], settings: { displayStyleComputer: 'large' } }));
    const card = await within(await places()).findByRole('link', { name: /Patches/ });
    expect(card).toHaveTextContent(/spool \d\d:\d\d–\d\d:\d\d/);
  });

  it('marks a printer that waits for a restart after its print, in a table and on a phone', async () => {
    const waiting = {
      ...patches,
      restartAfterPrint: {
        kind: 'klipper' as const,
        name: 'whiskers',
        since: TEST_NOW.toISOString(),
      },
    };
    const table = serve({ printers: [waiting], settings: { displayStyleComputer: 'table' } });
    const { unmount } = renderFarm(table);
    const row = within(await within(await places()).findByRole('table')).getByRole('row', {
      name: /Patches/,
    });
    expect(row).toHaveTextContent('Restart after the print');
    unmount();
    stubDevice('phone');
    renderFarm(serve({ printers: [waiting], settings: { displayStylePhone: 'table' } }));
    const list = await within(await places()).findByRole('list', { name: 'Printers' });
    expect(within(list).getByRole('link')).toHaveTextContent('Restart after the print');
  });

  it('opens one table in the sort I chose before', async () => {
    renderFarm(
      serve({ settings: { displayStyleComputer: 'table', displaySortComputer: 'state:desc' } }),
    );
    const table = await within(await places()).findByRole('table');
    expect(within(table).getByRole('columnheader', { name: /State/ })).toHaveAttribute(
      'aria-sort',
      'descending',
    );
  });

  it('opens only the first place when the setting says so, and folds any place on a computer', async () => {
    renderFarm(serve({ settings: { displayPlacesComputer: 'first' } }));
    const section = await places();
    const rack = await within(section).findByRole('region', { name: 'Cat tower' });
    const shelfRegion = within(section).getByRole('region', { name: 'Scratching post shelf' });
    const rackToggle = within(rack).getByRole('button', { name: 'Cat tower' });
    expect(rackToggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(rack).getByRole('link', { name: 'Patches' })).toBeInTheDocument();
    const shelfToggle = within(shelfRegion).getByRole('button', {
      name: 'Scratching post shelf · 1 printer',
    });
    expect(shelfToggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(shelfRegion).queryByRole('link')).toBeNull();
    expect(within(section).getByRole('button', { name: 'Unplaced · 1 printer' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );

    await userEvent.setup().click(rackToggle);
    expect(
      within(rack).getByRole('button', { name: 'Cat tower · 3 printers, 2 need you' }),
    ).toHaveAttribute('aria-expanded', 'false');
    expect(within(rack).queryByRole('link')).toBeNull();
  });

  it('folds every place on a phone by default, and one table never', async () => {
    stubDevice('phone');
    renderFarm(serve());
    const section = await places();
    const toggle = await within(section).findByRole('button', {
      name: 'Cat tower · 3 printers, 2 need you',
    });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(section).queryByRole('link', { name: 'Patches' })).toBeNull();
  });

  it('lists one table on a phone with a sort select above it', async () => {
    stubDevice('phone');
    const fetch = serve({ settings: { displayStylePhone: 'table' } });
    renderFarm(fetch);
    const user = userEvent.setup();
    const section = await places();
    const list = await within(section).findByRole('list', { name: 'Printers' });
    const names = () =>
      within(list)
        .getAllByRole('link')
        .map(
          (link) =>
            document.getElementById(link.getAttribute('aria-labelledby') ?? '')?.textContent,
        );
    expect(names()).toEqual(['Biscuit', 'Ginger', 'Loki', 'Mochi', 'Patches']);
    await user.click(within(section).getByRole('button', { name: /Sort by/ }));
    await user.click(await screen.findByRole('option', { name: 'Plate' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/mine',
        body: { displaySortPhone: 'file:asc' },
      }),
    );
    expect(names().slice(0, 2)).toEqual(['Biscuit', 'Patches']);
  });

  it('names the styles and the menu in Ukrainian', async () => {
    activateLocale('uk');
    const fetch = serve({ settings: { language: 'uk' } });
    renderFarm(fetch);
    const user = userEvent.setup();
    const section = await screen.findByRole('region', { name: 'Місця' });
    await user.click(await within(section).findByRole('button', { name: /^Картки/ }));
    expect(await screen.findByText('Ваш вигляд на комп’ютері')).toBeInTheDocument();
    expect(screen.getByRole('menuitemradio', { name: /^Таблиця за місцями/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitemradio', { name: /^Камери/ })).toBeInTheDocument();
  });

  it('keeps the tower and the shelf in the order of the places', async () => {
    renderFarm(serve({ places: [shelf, tower] }));
    const section = await places();
    await within(section).findByRole('region', { name: 'Cat tower' });
    const names = within(section)
      .getAllByRole('region')
      .map((region) => region.getAttribute('aria-label'));
    expect(names).toEqual(['Scratching post shelf', 'Cat tower', 'Unplaced']);
  });
});
