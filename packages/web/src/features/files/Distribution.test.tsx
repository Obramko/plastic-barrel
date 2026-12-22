import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { Me, PrinterView } from '../../app/api.ts';
import {
  fakeFetch,
  me,
  PRODUCTION_VIEWS,
  printer,
  printerProfile,
  printing,
  printRun,
  TEST_NOW,
} from '../../test/fixtures.ts';
import type { PrintRun } from '../printing/queries.ts';

const clock = new FakeClock(TEST_NOW);

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const operator = me({
  username: 'whiskers',
  permissions: [
    'printers.view',
    ...PRODUCTION_VIEWS,
    'files.distribute',
    'files.upload',
    'files.confirm',
  ],
});
const viewer = me({ username: 'socks', permissions: ['printers.view', ...PRODUCTION_VIEWS] });

const TOWER = printerProfile({ id: '00000000-0000-4000-8000-0000000000e1', name: 'Cat Tower 0.4' });
const PLATE = '00000000-0000-4000-8000-00000000aa01';
const VERSION = '00000000-0000-4000-8000-00000000aa03';
const OLDER = '00000000-0000-4000-8000-00000000aa02';
const id = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
const [LUNA, GINGER, TIGER, WHISKERS, PUMPKIN, SOCKS] = [1, 2, 3, 4, 5, 6].map(id) as [
  string,
  string,
  string,
  string,
  string,
  string,
];

const VIEWS = [
  printer({ id: LUNA, name: 'Luna', profileId: TOWER.id }),
  printer({ id: GINGER, name: 'Ginger', profileId: TOWER.id }),
  printing({ id: TIGER, name: 'Tiger', profileId: TOWER.id }),
  printer({
    id: WHISKERS,
    name: 'Whiskers',
    profileId: TOWER.id,
    state: 'offline',
    snapshot: { ...printer().snapshot, connection: 'unreachable' },
  }),
  printer({ id: PUMPKIN, name: 'Pumpkin', profileId: TOWER.id, mode: 'out_of_service' }),
  printer({ id: SOCKS, name: 'Socks', profileId: TOWER.id }),
];

const row = (
  printerId: string,
  name: string,
  over: { holds?: number[]; freeBytes?: number; folderOwnerId?: string } = {},
) => ({
  id: printerId,
  name,
  folderOwnerId: over.folderOwnerId ?? printerId,
  holds: (over.holds ?? []).map((number) => ({
    versionId: number === 3 ? VERSION : OLDER,
    number,
    since: '2026-10-25T14:10:00.000Z',
  })),
  freeBytes: over.freeBytes ?? 24_800_000_000,
});

const OVERVIEW = {
  current: { versionId: VERSION, number: 3, sizeBytes: 12_400_000 },
  printers: [
    row(GINGER, 'Ginger'),
    row(LUNA, 'Luna', { holds: [3, 2] }),
    row(PUMPKIN, 'Pumpkin'),
    row(SOCKS, 'Socks', { holds: [2], freeBytes: 1_000_000 }),
    row(TIGER, 'Tiger', { holds: [2] }),
    row(WHISKERS, 'Whiskers'),
  ],
  distribution: null as unknown,
};

function target(printerId: string, state: string, more: Record<string, unknown> = {}) {
  return {
    printerId,
    state,
    waitingFor: null,
    sentBytes: 0,
    totalBytes: 0,
    retryAt: null,
    problem: null,
    ...more,
  };
}

const version = {
  id: VERSION,
  number: 3,
  createdAt: '2026-10-20T10:00:00Z',
  filesDeletedAt: null,
  durationS: 7800,
  bedTempC: 60,
  yields: {},
  slots: [],
  roles: [],
  hasFile: true,
  unmapped: [],
  pauseChanges: [],
};

function serve(
  user: Me,
  overview = OVERVIEW,
  posted: unknown[] = [],
  farm: { views?: PrinterView[]; runs?: PrintRun[] } = {},
) {
  return fakeFetch((method, path, body, query) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/settings') {
      const values = { language: 'en', timeZone: 'UTC' };
      return { status: 200, body: { farm: values, mine: {}, effective: values } };
    }
    if (path === '/api/printers') return { status: 200, body: farm.views ?? VIEWS };
    if (path === '/api/print-runs') {
      return { status: 200, body: query.get('open') === 'true' ? (farm.runs ?? []) : [] };
    }
    if (['/api/notifications', '/api/places', '/api/filament-profiles'].includes(path)) {
      return { status: 200, body: [] };
    }
    if (path === '/api/parts') return { status: 200, body: [] };
    if (path === '/api/printer-profiles') return { status: 200, body: [TOWER] };
    if (path === '/api/printers/receiving') return { status: 200, body: [] };
    const plate = {
      id: PLATE,
      name: 'Wand handles x4',
      printerProfileId: TOWER.id,
      requiredTags: [],
      archived: false,
      versions: [version],
      currentVersionId: version.id,
    };
    if (path === '/api/plates') return { status: 200, body: [plate] };
    if (path === `/api/plates/${PLATE}`) return { status: 200, body: plate };
    if (path === `/api/plates/${PLATE}/printers-with-files`) return { status: 200, body: overview };
    if (path === `/api/plates/${PLATE}/distribute` && method === 'POST') {
      posted.push(body);
      return { status: 201, body: { id: 'd1' } };
    }
    if (path === '/api/distributions/d1/cancel' && method === 'POST') {
      posted.push(body);
      return { status: 200, body: { id: 'd1' } };
    }
    if (path === `/api/plate-versions/${VERSION}/files`) {
      return {
        status: 200,
        body: {
          original: { sizeBytes: 12_400_000, url: '/original' },
          marked: { sizeBytes: 12_400_070, url: '/marked' },
          thumbnail: null,
          printerPath: 'farm/Wand handles x4 v3.gcode',
          origin: null,
        },
      };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderAt(path: string, fetcher: typeof fetch) {
  const history = createMemoryHistory({ initialEntries: [path] });
  render(<App fetch={fetcher} clock={clock} history={history} />);
}

describe('distributing a plate from its page', () => {
  beforeEach(() => vi.stubGlobal('WebSocket', SilentSocket));
  afterEach(() => vi.unstubAllGlobals());

  it('the list shows who holds which version', async () => {
    renderAt(`/plates/${PLATE}`, serve(operator));
    const list = await screen.findByRole('region', { name: 'On printers' });
    const luna = (await within(list).findByRole('rowheader', { name: /Luna/ })).closest('tr');
    expect(luna).not.toBeNull();
    expect(within(luna as HTMLElement).getByText(/Here since/)).toBeVisible();
    expect(within(luna as HTMLElement).getByText('version 2')).toBeVisible();
    const ginger = within(list)
      .getByRole('rowheader', { name: /Ginger/ })
      .closest('tr');
    expect(within(ginger as HTMLElement).getByText('Not here yet')).toBeVisible();
    expect(await screen.findByText('1 of 6 printers')).toBeVisible();
  });

  it('each printer says where it stands, in the list and in the dialog', async () => {
    const user = userEvent.setup();
    renderAt(`/plates/${PLATE}`, serve(operator));
    const list = await screen.findByRole('region', { name: 'On printers' });
    expect(await within(list).findByRole('rowheader', { name: /Luna/ })).toHaveTextContent(
      'Cat tower · A1',
    );
    await user.click(await screen.findByRole('button', { name: /Distribute to printers/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Distribute version 3 to printers' });
    expect(within(dialog).getByRole('checkbox', { name: /Ginger/ })).toHaveAccessibleName(
      /Cat tower · A1/,
    );
  });

  it('a start under way says its step, as the farm does', async () => {
    const bed = {
      id: 'heater_bed',
      kind: 'bed',
      temperature: 48,
      target: 60,
      power: 1,
      maxPower: 1,
    };
    const views = VIEWS.map((view) =>
      view.id === GINGER
        ? { ...view, state: 'heating', snapshot: { ...view.snapshot, heaters: [bed] } }
        : view,
    );
    const runs = [
      printRun({ id: 'run-ginger', printerId: GINGER, printerName: 'Ginger', state: 'preheating' }),
      printRun({
        id: 'run-socks',
        printerId: SOCKS,
        printerName: 'Socks',
        state: 'uploading',
        upload: { sentBytes: 3_100_000, totalBytes: 12_400_000 },
      }),
    ];
    renderAt(`/plates/${PLATE}`, serve(operator, OVERVIEW, [], { views, runs }));
    const list = await screen.findByRole('region', { name: 'On printers' });
    const rowOf = async (name: RegExp) =>
      (await within(list).findByRole('rowheader', { name })).closest('tr') as HTMLElement;
    expect(
      await within(await rowOf(/Ginger/)).findByText('Heating the bed 48/60 °C'),
    ).toBeVisible();
    expect(await within(await rowOf(/Socks/)).findByText('Sending the file 25%')).toBeVisible();
  });

  it('no button without files.distribute', async () => {
    renderAt(`/plates/${PLATE}`, serve(viewer));
    await screen.findByRole('region', { name: 'On printers' });
    expect(screen.queryByRole('button', { name: /Distribute to printers/ })).toBeNull();
  });

  it('no button when every printer has it', async () => {
    const everyone = {
      ...OVERVIEW,
      printers: OVERVIEW.printers.map((p) => ({
        ...p,
        holds: [{ versionId: VERSION, number: 3, since: '2026-10-25T14:10:00.000Z' }],
      })),
    };
    renderAt(`/plates/${PLATE}`, serve(operator, everyone));
    expect(await screen.findByText('On all 6 printers')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Distribute to printers/ })).toBeNull();
  });

  it('the dialog ticks every working printer and says when the file goes', async () => {
    const user = userEvent.setup();
    const posted: unknown[] = [];
    renderAt(`/plates/${PLATE}`, serve(operator, OVERVIEW, posted));
    await user.click(await screen.findByRole('button', { name: /Distribute to printers/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Distribute version 3 to printers' });

    expect(within(dialog).getByRole('checkbox', { name: /Ginger/ })).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: /Tiger/ })).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: /Whiskers/ })).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: /Pumpkin/ })).not.toBeChecked();
    expect(within(dialog).getByText('When it is back online')).toBeVisible();
    expect(within(dialog).getByText('1 now, 2 later')).toBeVisible();

    await user.click(within(dialog).getByRole('button', { name: 'Send to 3 printers' }));
    await waitFor(() => expect(posted).toEqual([{ printerIds: [GINGER, TIGER, WHISKERS] }]));
  });

  it('a printer short of space cannot be ticked', async () => {
    const user = userEvent.setup();
    renderAt(`/plates/${PLATE}`, serve(operator));
    await user.click(await screen.findByRole('button', { name: /Distribute to printers/ }));
    const dialog = await screen.findByRole('dialog');
    const socks = within(dialog).getByRole('checkbox', { name: /Socks/ });
    expect(socks).toBeDisabled();
    expect(socks).not.toBeChecked();
    expect(within(dialog).getByText('The file needs 12.4 MB')).toBeVisible();
  });

  it('printers of one folder are one row', async () => {
    const user = userEvent.setup();
    const shared = {
      ...OVERVIEW,
      printers: [
        row(GINGER, 'Ginger'),
        row(LUNA, 'Luna', { holds: [3] }),
        row(TIGER, 'Tiger', { folderOwnerId: GINGER }),
      ],
    };
    const posted: unknown[] = [];
    renderAt(`/plates/${PLATE}`, serve(operator, shared, posted));
    await user.click(await screen.findByRole('button', { name: /Distribute to printers/ }));
    const dialog = await screen.findByRole('dialog');

    expect(within(dialog).getByRole('checkbox', { name: /Ginger, Tiger/ })).toBeChecked();
    expect(within(dialog).getByText('One folder: the file goes once')).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Send to 1 printer' }));
    await waitFor(() => expect(posted).toEqual([{ printerIds: [GINGER] }]));
  });

  it('the strip follows the distribution and stops the rest', async () => {
    const user = userEvent.setup();
    const running = {
      ...OVERVIEW,
      distribution: {
        id: 'd1',
        versionId: VERSION,
        startedBy: 'Tabby',
        startedAt: '2026-10-26T14:32:00.000Z',
        targets: [
          target(GINGER, 'sending', { sentBytes: 7_700_000, totalBytes: 12_400_000 }),
          target(TIGER, 'waiting', { waitingFor: 'print_end' }),
          target(WHISKERS, 'waiting', { waitingFor: 'online' }),
        ],
      },
    };
    const posted: unknown[] = [];
    renderAt(`/plates/${PLATE}`, serve(operator, running, posted));
    expect(await screen.findByText('Sending version 3 to 3 printers')).toBeVisible();
    expect(screen.getByText(/1 sending, 2 get it later/)).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Cancel the rest' }));
    await waitFor(() => expect(posted).toEqual([{}]));
  });

  it('a failure on one printer can be tried again', async () => {
    const failed = {
      ...OVERVIEW,
      distribution: {
        id: 'd1',
        versionId: VERSION,
        startedBy: null,
        startedAt: '2026-10-26T14:32:00.000Z',
        targets: [target(SOCKS, 'failed', { problem: 'checksum' }), target(GINGER, 'done')],
      },
    };
    renderAt(`/plates/${PLATE}`, serve(operator, failed));
    expect(await screen.findByText('Socks did not get version 3')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Try Socks again' })).toBeVisible();
    expect(screen.getByText('The file arrived damaged, twice')).toBeVisible();
  });
});
