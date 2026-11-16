import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { Me } from '../../app/api.ts';
import {
  fakeFetch,
  me,
  PRODUCTION_VIEWS,
  printer,
  printerProfile,
  printing,
  TEST_NOW,
} from '../../test/fixtures.ts';

const clock = new FakeClock(TEST_NOW);

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const CAT_TOWER = printerProfile({
  id: '00000000-0000-4000-8000-0000000000e1',
  name: 'Cat Tower 0.4',
});
const KITTEN = printerProfile({
  id: '00000000-0000-4000-8000-0000000000e2',
  name: 'Kitten Mini 0.6',
});
const LUNA = '00000000-0000-4000-8000-00000000a001';
const MITTENS = '00000000-0000-4000-8000-00000000a002';
const TIGER = '00000000-0000-4000-8000-00000000a003';
const SOCKS = '00000000-0000-4000-8000-00000000a004';

const printers = [
  printer({ id: LUNA, name: 'Luna', profileId: CAT_TOWER.id }),
  printer({ id: MITTENS, name: 'Mittens', profileId: CAT_TOWER.id }),
  printing({ id: TIGER, name: 'Tiger', profileId: CAT_TOWER.id }),
  printer({ id: SOCKS, name: 'Socks', profileId: KITTEN.id }),
];
// Tiger's print is at 34 %.
(printers[2] as ReturnType<typeof printing>).snapshot.job.progress = 0.34;
(printers[2] as ReturnType<typeof printing>).snapshot.job.printDurationS = null;

const everything = [
  'printers.view',
  ...PRODUCTION_VIEWS,
  'files.upload',
  'files.confirm',
  'prints.start',
];
const staff = me({ username: 'tabby', permissions: everything });
const starter = me({
  username: 'whiskers',
  permissions: ['printers.view', ...PRODUCTION_VIEWS, 'prints.start'],
});
const viewer = me({ username: 'ginger', permissions: ['printers.view', ...PRODUCTION_VIEWS] });

const idOf = (n: number) => `00000000-0000-4000-8000-0000000f${String(n).padStart(4, '0')}`;

/** A one-off file as `GET /api/one-off-files` lists it: sent today from the slicer, never printed. */
function oneOff(n: number, overrides: Record<string, unknown> = {}) {
  return {
    id: idOf(n),
    originalName: `Keychain cat ${n}.gcode`,
    thumbnailUrl: null,
    sentBy: staff.id,
    sentByName: 'whiskers',
    source: 'slicer',
    slicer: 'OrcaSlicer',
    profile: { id: CAT_TOWER.id, name: 'Cat Tower 0.4' },
    createdAt: '2026-10-26T14:02:00.000Z',
    openRun: null,
    runCount: 0,
    printedCount: 0,
    lastRun: null,
    lastPrinted: null,
    cannotStart: null,
    removeAt: null,
    ...overrides,
  };
}

function preview(refusals: string[] = [], hurdles: string[] = []) {
  return {
    allocation: [],
    spool: {
      id: '42',
      filamentId: '7',
      material: 'PLA',
      colour: 'FFCC00',
      remainingG: 640,
      source: 'spoolman',
    },
    tools: [],
    warnings: [],
    runout: [],
    block: null,
    power: { free: true, source: 'Cat room socket' },
    hurdles,
    refusals,
    bedOverrun: null,
    strayHeat: false,
    batches: [],
    names: { parts: {}, profiles: {} },
    oneOff: { durationS: 2700, bedTempC: 60, grams: 12.4 },
  };
}

interface Served {
  user?: Me;
  files?: ReturnType<typeof oneOff>[];
  keepDays?: number;
  /** Start previews that fail, by printer: the status and error code the server answers. */
  previewFails?: Record<string, { status: number; code?: string }>;
  /** Whether the printer profiles fail to load. */
  profilesFail?: boolean;
}

function serve({
  user = staff,
  files = [],
  keepDays = 0,
  previewFails = {},
  profilesFail = false,
}: Served = {}) {
  let list = files;
  return fakeFetch((method, path, _body, query) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/settings') {
      const values = {
        language: 'en',
        timeZone: 'UTC',
        stockFeature: 'on',
        oneOffKeepDays: keepDays,
      };
      return { status: 200, body: { farm: values, mine: {}, effective: values } };
    }
    if (path === '/api/one-off-files') return { status: 200, body: list };
    if (path === '/api/printers') return { status: 200, body: printers };
    if (path === '/api/printer-profiles') {
      return profilesFail ? { status: 500 } : { status: 200, body: [CAT_TOWER, KITTEN] };
    }
    const previewOf = /^\/api\/printers\/([^/]+)\/start-preview$/.exec(path);
    if (previewOf !== null) {
      if (query.get('uploadId') === null) return { status: 400 };
      const failing = previewFails[previewOf[1] ?? ''];
      if (failing !== undefined) {
        return { status: failing.status, body: { error: 'Refused', code: failing.code } };
      }
      return {
        status: 200,
        body:
          previewOf[1] === MITTENS
            ? preview([], ['not_cleared'])
            : previewOf[1] === TIGER
              ? preview(['printing'])
              : preview(),
      };
    }
    if (method === 'POST' && /^\/api\/printers\/[^/]+\/print$/.test(path)) {
      return { status: 202, body: { runId: 'run-1' } };
    }
    const discard = /^\/api\/uploads\/([^/]+)\/discard$/.exec(path);
    if (discard !== null && method === 'POST') {
      list = list.filter((file) => file.id !== discard[1]);
      return { status: 204 };
    }
    if (
      [
        '/api/notifications',
        '/api/places',
        '/api/orders',
        '/api/products',
        '/api/parts',
        '/api/plates',
        '/api/uploads',
        '/api/imports',
      ].includes(path)
    ) {
      return { status: 200, body: [] };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderAt(path: string, fetch: typeof globalThis.fetch) {
  const history = createMemoryHistory({ initialEntries: [path] });
  render(<App fetch={fetch} clock={clock} history={history} />);
  return history;
}

function section() {
  return screen.getByRole('region', { name: 'One-off files' });
}

function row(name: string) {
  const item = within(section())
    .getAllByRole('listitem')
    .find((entry) => within(entry).queryByText(name) !== null);
  if (item === undefined) throw new Error(`no row for ${name}`);
  return item;
}

describe('one-off files on the plates page', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is absent when there are none', async () => {
    const fetch = serve();
    renderAt('/plates', fetch);
    await waitFor(() =>
      expect(fetch.calls.some((call) => call.path === '/api/one-off-files')).toBe(true),
    );
    await waitFor(() => expect(screen.queryByText('Loading the one-off files…')).toBeNull());
    expect(screen.queryByRole('region', { name: 'One-off files' })).toBeNull();
  });

  it('lists ten, then shows the rest on Show 4 more', async () => {
    const user = userEvent.setup();
    const files = Array.from({ length: 14 }, (_, i) => oneOff(i + 1));
    renderAt('/plates', serve({ files }));
    await screen.findByRole('region', { name: 'One-off files' });
    expect(within(section()).getAllByRole('listitem')).toHaveLength(10);
    await user.click(within(section()).getByRole('button', { name: 'Show 4 more' }));
    expect(within(section()).getAllByRole('listitem')).toHaveLength(14);
    expect(within(section()).queryByRole('button', { name: /Show \d+ more/ })).toBeNull();
    // Focus goes to the first row the button brought, not back to the page.
    expect(within(section()).getAllByRole('listitem')[10]).toHaveFocus();
  });

  it('says how long the farm keeps them', async () => {
    renderAt('/plates', serve({ files: [oneOff(1)] }));
    expect(
      await screen.findByText(
        'Printed without a plate or parts. The farm keeps them until you delete them.',
      ),
    ).toBeVisible();
  });

  it('says how long the farm keeps them with the setting', async () => {
    renderAt('/plates', serve({ files: [oneOff(1)], keepDays: 30 }));
    expect(
      await screen.findByText(
        'Printed without a plate or parts. The farm keeps them for 30 days after the last print.',
      ),
    ).toBeVisible();
  });

  it('says who sent each, from where, for which profile, when, and its state', async () => {
    renderAt(
      '/plates',
      serve({
        files: [
          oneOff(1, {
            openRun: {
              id: 'run-9',
              printerId: TIGER,
              printerName: 'Tiger',
              state: 'printing',
              startedAt: '2026-10-26T22:00:00.000Z',
            },
            runCount: 1,
          }),
          oneOff(2, {
            sentByName: 'tabby',
            source: 'browser',
            createdAt: '2026-10-12T09:15:00.000Z',
            slicer: null,
            runCount: 4,
            printedCount: 3,
            lastRun: { endedAt: '2026-10-25T20:00:00.000Z', printerName: 'Mittens' },
            lastPrinted: { endedAt: '2026-10-24T08:40:00.000Z', printerName: 'Luna' },
            removeAt: '2026-11-07T08:40:00.000Z',
          }),
          oneOff(3, { cannotStart: 'one_off_pause_change' }),
          oneOff(4, { cannotStart: 'other_profile' }),
          oneOff(5, { slicer: null }),
        ],
      }),
    );
    await screen.findByRole('region', { name: 'One-off files' });
    expect(
      within(row('Keychain cat 1.gcode')).getByText(
        'whiskers · from OrcaSlicer · Cat Tower 0.4 · today 14:02',
      ),
    ).toBeVisible();
    expect(within(row('Keychain cat 1.gcode')).getByText('Printing on Tiger, 34 %')).toBeVisible();
    expect(
      within(row('Keychain cat 2.gcode')).getByText(
        'tabby · from the browser · Cat Tower 0.4 · Oct 12, 09:15',
      ),
    ).toBeVisible();
    expect(
      within(row('Keychain cat 2.gcode')).getByText(
        'Printed 3 times, last on Luna on Oct 24 at 08:40',
      ),
    ).toBeVisible();
    expect(within(row('Keychain cat 2.gcode')).getByText('Removed in 12 days')).toBeVisible();
    expect(
      within(row('Keychain cat 5.gcode')).getByText(
        'whiskers · from the slicer · Cat Tower 0.4 · today 14:02',
      ),
    ).toBeVisible();
    expect(
      within(row('Keychain cat 3.gcode')).getByText('Filament changes at a pause need a plate'),
    ).toBeVisible();
    expect(
      within(row('Keychain cat 4.gcode')).getByText(
        'Sliced for another printer profile, so it starts on no printer',
      ),
    ).toBeVisible();
  });

  it('says a file was not printed yet, also when its only run was cancelled', async () => {
    renderAt(
      '/plates',
      serve({
        files: [
          oneOff(1),
          oneOff(2, {
            runCount: 1,
            lastRun: { endedAt: '2026-10-26T20:00:00.000Z', printerName: 'Luna' },
          }),
        ],
      }),
    );
    await screen.findByRole('region', { name: 'One-off files' });
    expect(within(row('Keychain cat 1.gcode')).getByText('Not printed yet')).toBeVisible();
    expect(within(row('Keychain cat 2.gcode')).getByText('Not printed yet')).toBeVisible();
  });

  it('keeps each middle dot of a meta line between words, never at a line’s edge', async () => {
    renderAt('/plates', serve({ files: [oneOff(1, { removeAt: '2026-11-07T08:40:00.000Z' })] }));
    await screen.findByRole('region', { name: 'One-off files' });
    const origin = within(row('Keychain cat 1.gcode')).getByText(/^whiskers/);
    // No break on either side of a dot: a line breaks inside a part, never next to a dot.
    expect(origin.textContent).toBe(
      'whiskers\u00a0·\u00a0from OrcaSlicer\u00a0·\u00a0Cat Tower 0.4\u00a0·\u00a0today 14:02',
    );
    // The removal date has a line of its own, with no dot to strand.
    expect(within(row('Keychain cat 1.gcode')).getByText('Removed in 12 days').textContent).toBe(
      'Removed in 12 days',
    );
    expect(within(row('Keychain cat 1.gcode')).queryByText('·')).toBeNull();
  });

  it('offers Print once only when the file can start and the person may start prints', async () => {
    renderAt(
      '/plates',
      serve({
        files: [
          oneOff(1),
          oneOff(2, {
            openRun: {
              id: 'run-9',
              printerId: TIGER,
              printerName: 'Tiger',
              state: 'printing',
              startedAt: '2026-10-26T22:00:00.000Z',
            },
            runCount: 1,
          }),
          oneOff(3, { cannotStart: 'other_profile' }),
        ],
      }),
    );
    await screen.findByRole('region', { name: 'One-off files' });
    const one = row('Keychain cat 1.gcode');
    expect(within(one).getByRole('button', { name: 'Print once' })).toBeVisible();
    expect(within(one).getByRole('button', { name: 'Link to a plate…' })).toBeVisible();
    expect(within(one).getByRole('button', { name: 'Delete Keychain cat 1.gcode' })).toBeVisible();
    expect(
      within(row('Keychain cat 2.gcode')).queryByRole('button', { name: 'Print once' }),
    ).toBeNull();
    expect(
      within(row('Keychain cat 3.gcode')).queryByRole('button', { name: 'Print once' }),
    ).toBeNull();
  });

  it('shows a person who only starts prints no Link or Delete', async () => {
    renderAt('/plates', serve({ user: starter, files: [oneOff(1)] }));
    await screen.findByRole('region', { name: 'One-off files' });
    const one = row('Keychain cat 1.gcode');
    expect(within(one).getByRole('button', { name: 'Print once' })).toBeVisible();
    expect(within(one).queryByRole('button', { name: 'Link to a plate…' })).toBeNull();
    expect(within(one).queryByRole('button', { name: /Delete/ })).toBeNull();
  });

  it('shows a viewer the list without buttons', async () => {
    renderAt('/plates', serve({ user: viewer, files: [oneOff(1)] }));
    await screen.findByRole('region', { name: 'One-off files' });
    expect(within(row('Keychain cat 1.gcode')).queryByRole('button')).toBeNull();
  });

  it('Delete asks once, naming the file, then discards it', async () => {
    const user = userEvent.setup();
    const fetch = serve({ files: [oneOff(1), oneOff(2)] });
    renderAt('/plates', fetch);
    await screen.findByRole('region', { name: 'One-off files' });
    await user.click(
      within(row('Keychain cat 1.gcode')).getByRole('button', {
        name: 'Delete Keychain cat 1.gcode',
      }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Delete Keychain cat 1.gcode?' });
    expect(within(dialog).getByText(/Its prints stay in history/)).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Delete the file' }));
    await waitFor(() =>
      expect(
        fetch.calls.some(
          (call) => call.method === 'POST' && call.path === `/api/uploads/${idOf(1)}/discard`,
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(screen.queryByText('Keychain cat 1.gcode')).toBeNull());
    expect(screen.getByText('Keychain cat 2.gcode')).toBeVisible();
  });

  it('Link to a plate… opens Link the file on the upload', async () => {
    const user = userEvent.setup();
    const fetch = serve({ files: [oneOff(1)] });
    renderAt('/plates', fetch);
    await screen.findByRole('region', { name: 'One-off files' });
    await user.click(
      within(row('Keychain cat 1.gcode')).getByRole('button', { name: 'Link to a plate…' }),
    );
    await screen.findByRole('dialog', { name: 'Link the file' });
    await waitFor(() =>
      expect(fetch.calls.some((call) => call.path === `/api/uploads/${idOf(1)}`)).toBe(true),
    );
  });

  it('Print once offers the printers of the file’s profile, then starts the file there', async () => {
    const user = userEvent.setup();
    const fetch = serve({ files: [oneOff(1)] });
    renderAt('/plates', fetch);
    await screen.findByRole('region', { name: 'One-off files' });
    await user.click(
      within(row('Keychain cat 1.gcode')).getByRole('button', { name: 'Print once' }),
    );
    const chooser = await screen.findByRole('dialog', { name: 'Print Keychain cat 1.gcode once' });
    const luna = await within(chooser).findByRole('radio', { name: /Luna/ });
    expect(await within(chooser).findByRole('radio', { name: /Mittens/ })).toBeDisabled();
    expect(await within(chooser).findByRole('radio', { name: /Tiger/ })).toBeDisabled();
    expect(within(chooser).queryByRole('radio', { name: /Socks/ })).toBeNull();
    await waitFor(() => expect(luna).toBeEnabled());
    await user.click(luna);
    await user.click(within(chooser).getByRole('button', { name: 'Print on Luna' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Print Keychain cat 1.gcode once on Luna',
    });
    expect(within(dialog).getByText(/no plate and no parts/)).toBeVisible();
    expect(within(dialog).queryByText('Where the parts go')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Start printing' }));
    await waitFor(() =>
      expect(
        fetch.calls.find(
          (call) => call.method === 'POST' && call.path === `/api/printers/${LUNA}/print`,
        )?.body,
      ).toMatchObject({ uploadId: idOf(1), overrideBlock: false, power: 'wait' }),
    );
    const sent = fetch.calls.find(
      (call) => call.method === 'POST' && call.path === `/api/printers/${LUNA}/print`,
    )?.body as Record<string, unknown>;
    expect(sent).not.toHaveProperty('allocation');
  });

  it('opens Print once for the file a link names, then drops the parameter', async () => {
    const history = renderAt(
      `/plates?printOnce=${idOf(2)}`,
      serve({ files: [oneOff(1), oneOff(2)] }),
    );
    expect(
      await screen.findByRole('dialog', { name: 'Print Keychain cat 2.gcode once' }),
    ).toBeVisible();
    await waitFor(() => expect(history.location.search).not.toContain('printOnce'));
  });

  it('opens no Print once from a link for a file that prints now, and says why', async () => {
    const history = renderAt(
      `/plates?printOnce=${idOf(2)}`,
      serve({
        files: [
          oneOff(1),
          oneOff(2, {
            openRun: {
              id: 'run-9',
              printerId: TIGER,
              printerName: 'Tiger',
              state: 'printing',
              startedAt: '2026-10-26T22:00:00.000Z',
            },
            runCount: 1,
          }),
        ],
      }),
    );
    expect(
      await screen.findByText('Keychain cat 2.gcode cannot be printed once now. Its row says why.'),
    ).toBeVisible();
    await waitFor(() => expect(history.location.search).not.toContain('printOnce'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens no Print once from a link for a file that cannot start', async () => {
    renderAt(
      `/plates?printOnce=${idOf(2)}`,
      serve({ files: [oneOff(1), oneOff(2, { cannotStart: 'other_profile' })] }),
    );
    expect(
      await screen.findByText('Keychain cat 2.gcode cannot be printed once now. Its row says why.'),
    ).toBeVisible();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says a file a link names is no longer on the farm', async () => {
    const history = renderAt(`/plates?printOnce=${idOf(9)}`, serve({ files: [oneOff(1)] }));
    expect(await screen.findByText('This one-off file is no longer on the farm.')).toBeVisible();
    await waitFor(() => expect(history.location.search).not.toContain('printOnce'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('the chooser says which printer it could not check', async () => {
    const user = userEvent.setup();
    renderAt('/plates', serve({ files: [oneOff(1)], previewFails: { [LUNA]: { status: 500 } } }));
    await screen.findByRole('region', { name: 'One-off files' });
    await user.click(
      within(row('Keychain cat 1.gcode')).getByRole('button', { name: 'Print once' }),
    );
    const chooser = await screen.findByRole('dialog', { name: 'Print Keychain cat 1.gcode once' });
    const luna = await within(chooser).findByRole('radio', { name: /Luna/ });
    await within(chooser).findByText('Could not check this printer.');
    expect(luna).toBeDisabled();
    expect(within(chooser).queryByText('Checking…')).toBeNull();
  });

  it('the chooser says the file is gone when the farm no longer has it', async () => {
    const user = userEvent.setup();
    const gone = { status: 404, code: 'upload_not_found' };
    renderAt(
      '/plates',
      serve({
        files: [oneOff(1)],
        previewFails: { [LUNA]: gone, [MITTENS]: gone, [TIGER]: gone },
      }),
    );
    await screen.findByRole('region', { name: 'One-off files' });
    await user.click(
      within(row('Keychain cat 1.gcode')).getByRole('button', { name: 'Print once' }),
    );
    const chooser = await screen.findByRole('dialog', { name: 'Print Keychain cat 1.gcode once' });
    expect(await within(chooser).findByText('This file is no longer on the farm.')).toBeVisible();
    expect(within(chooser).queryByRole('radio')).toBeNull();
    // Nothing is left to print, so there is no button for it.
    expect(within(chooser).queryByRole('button', { name: /^Print/ })).toBeNull();
  });

  it('the chooser names the file’s profile even before the profiles load', async () => {
    const user = userEvent.setup();
    renderAt('/plates', serve({ files: [oneOff(1)], profilesFail: true }));
    await screen.findByRole('region', { name: 'One-off files' });
    await user.click(
      within(row('Keychain cat 1.gcode')).getByRole('button', { name: 'Print once' }),
    );
    const chooser = await screen.findByRole('dialog', { name: 'Print Keychain cat 1.gcode once' });
    expect(within(chooser).getByRole('heading', { name: 'Cat Tower 0.4' })).toBeVisible();
    expect(within(chooser).queryByText(CAT_TOWER.id)).toBeNull();
  });
});
