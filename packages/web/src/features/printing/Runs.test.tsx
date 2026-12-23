import { FakeClock } from '@plastic-barrel/core';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeFetch, me, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { PrinterTable } from '../farm/PrinterTables.tsx';
import type { PrintRun } from './queries.ts';
import { OrderRuns, RunHistory } from './RunHistory.tsx';
import { RunCard, RunStatus } from './RunStatus.tsx';

const LUNA = '00000000-0000-4000-8000-00000000aaaa';
const STAFF = ['printers.view', 'prints.start'];

function run(change: Partial<PrintRun> = {}): PrintRun {
  return {
    id: 'run-1',
    printerId: LUNA,
    printerName: 'Luna',
    versionId: 'v',
    uploadId: null,
    uploadKept: false,
    plate: { id: 'p', name: 'Wand handles x4', versionNumber: 3 },
    source: 'manager',
    startedBy: 'u',
    startedByName: 'Tabby',
    path: 'Cat Café/Wand handles x4 v3.gcode',
    jobId: null,
    state: 'preheating',
    outcome: null,
    reason: null,
    stopCause: null,
    yields: {},
    rejects: {},
    rejectReasonId: null,
    excludedParts: {},
    loop: null,
    details: null,
    allocation: [
      {
        orderId: 'o',
        orderName: 'Cat wands',
        partId: 'h',
        partName: 'Wand handle',
        count: 4,
      },
    ],
    slots: [],
    overrides: { block: null, overBudget: false },
    reachedAt: { uploading: '2026-10-26T23:40:00.000Z' },
    changesPassed: 0,
    spoolChanges: [],
    pauseChange: null,
    settledAt: null,
    createdAt: '2026-10-26T23:40:00.000Z',
    upload: null,
    ...change,
  };
}

const heating = printer({
  id: LUNA,
  name: 'Luna',
  state: 'heating',
  snapshot: {
    ...printer().snapshot,
    heaters: [
      { id: 'heater_bed', kind: 'bed', temperature: 48, target: 60, power: 1, maxPower: 1 },
    ],
  },
});

function serve(runs: PrintRun[], history: PrintRun[] = runs) {
  return fakeFetch((_method, path, _body, query) => {
    if (path === '/api/auth/me') return { status: 200, body: me({ permissions: STAFF }) };
    if (path === '/api/print-runs') {
      return { status: 200, body: query.get('open') === 'true' ? runs : history };
    }
    return { status: 204 };
  });
}

const clock = () => new FakeClock(TEST_NOW);

describe('a run on the printer’s page', () => {
  it('uploading shows 5.0 of 12.4 MB, the speed and the time left', async () => {
    renderInApp(
      <RunCard
        printer={printer({ id: LUNA, name: 'Luna' })}
        run={run({ state: 'uploading', upload: { sentBytes: 5_000_000, totalBytes: 12_400_000 } })}
        reports={[
          { sentBytes: 3_900_000, at: 0 },
          { sentBytes: 5_000_000, at: 1000 },
        ]}
      />,
      { fetch: serve([]), clock: clock() },
    );
    expect(await screen.findByText('5.0 / 12.4 MB')).toBeInTheDocument();
    expect(screen.getByText('1.1 MB/s, about 7 s left')).toBeInTheDocument();
  });

  it('a start leads with what it prints: the plate, its picture and what it makes', async () => {
    renderInApp(<RunCard printer={heating} run={run()} reports={[]} />, {
      fetch: serve([]),
      clock: clock(),
    });
    expect(await screen.findByRole('heading', { name: 'Starting a print' })).toBeInTheDocument();
    expect(screen.getByText('Wand handles x4')).toBeInTheDocument();
    expect(document.querySelector('img')?.getAttribute('src')).toBe(
      '/api/plate-versions/v/files/thumbnail',
    );
    expect(screen.getByText('4 × Wand handle: Cat wands')).toBeInTheDocument();
  });

  it('the picture and what it makes lead to the part’s page', async () => {
    renderInApp(<RunCard printer={heating} run={run()} reports={[]} />, {
      fetch: serve([]),
      clock: clock(),
    });
    await screen.findByRole('heading', { name: 'Starting a print' });
    expect(screen.getByRole('link', { name: 'Wand handles x4' })).toHaveAttribute(
      'href',
      '/parts/h',
    );
    // The picture leads there too, out of the tab order beside the name's link.
    expect(document.querySelector('img')?.closest('a')).toHaveAttribute('href', '/parts/h');
    expect(screen.getByRole('link', { name: '4 × Wand handle: Cat wands' })).toHaveAttribute(
      'href',
      '/parts/h',
    );
  });

  it('the picture of a plate that makes several parts leads to the plate’s page', async () => {
    const [handles] = run().allocation;
    if (handles === undefined) throw new Error('the run has no line');
    const two = run({
      allocation: [handles, { ...handles, partId: 'f', partName: 'Feather clip', count: 8 }],
    });
    renderInApp(<RunCard printer={heating} run={two} reports={[]} />, {
      fetch: serve([]),
      clock: clock(),
    });
    await screen.findByRole('heading', { name: 'Starting a print' });
    expect(screen.getByRole('link', { name: 'Wand handles x4' })).toHaveAttribute(
      'href',
      '/plates/p',
    );
    expect(document.querySelector('img')?.closest('a')).toHaveAttribute('href', '/plates/p');
    expect(screen.getByRole('link', { name: '8 × Feather clip: Cat wands' })).toHaveAttribute(
      'href',
      '/parts/f',
    );
  });

  it('the file and the version wait behind the button beside the plate', async () => {
    const user = userEvent.setup();
    renderInApp(<RunCard printer={heating} run={run()} reports={[]} />, {
      fetch: serve([]),
      clock: clock(),
    });
    expect(screen.queryByText('Cat Café/Wand handles x4 v3.gcode')).toBeNull();
    await user.click(await screen.findByRole('button', { name: 'File of Wand handles x4' }));
    expect(await screen.findByText('Cat Café/Wand handles x4 v3.gcode')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
  });

  it('waiting for power names the power source and shows Cancel', async () => {
    const plugged = printer({
      ...heating,
      power: { sourceId: 's', sourceName: 'Wall socket', cost: 1, from: 'printer' },
    });
    renderInApp(
      <RunCard printer={plugged} run={run({ state: 'waiting_for_power' })} reports={[]} />,
      { fetch: serve([]), clock: clock() },
    );
    expect(await screen.findByRole('button', { name: 'Cancel the start' })).toBeInTheDocument();
    expect(
      screen.getByText('Wall socket is busy. Luna starts by itself when power is free.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('listitem', { current: 'step' })).toHaveTextContent('Power');
  });

  it('pre-heating shows 48 of 60 °C on the bed’s step', async () => {
    renderInApp(<RunCard printer={heating} run={run()} reports={[]} />, {
      fetch: serve([]),
      clock: clock(),
    });
    expect(await screen.findByText('48/60 °C')).toBeInTheDocument();
    expect(screen.getByRole('listitem', { current: 'step' })).toHaveTextContent('Bed');
    expect(screen.getByText('4 × Wand handle: Cat wands')).toBeInTheDocument();
    expect(screen.getByText(/started by Tabby/)).toBeInTheDocument();
  });

  it('a start that was sent cannot be cancelled', async () => {
    renderInApp(<RunCard printer={heating} run={run({ state: 'starting' })} reports={[]} />, {
      fetch: serve([]),
      clock: clock(),
    });
    await screen.findByRole('heading', { name: 'Starting a print' });
    expect(screen.queryByRole('button', { name: 'Cancel the start' })).toBeNull();
  });

  it('an unclear run offers the two answers', async () => {
    const user = userEvent.setup();
    const fetch = serve([]);
    renderInApp(<RunCard printer={heating} run={run({ state: 'unclear' })} reports={[]} />, {
      fetch,
      clock: clock(),
    });
    expect(await screen.findByText('We do not know whether Luna started')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'It is printing' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'It did not start' }));
    expect(fetch.calls.find((call) => call.path.endsWith('/resolve'))?.body).toEqual({
      printing: false,
    });
  });

  it('an unclear run on a printer with a job history has no buttons: the manager looks itself', async () => {
    const withHistory = printer({ ...heating, capabilities: ['status', 'job_history'] });
    renderInApp(<RunCard printer={withHistory} run={run({ state: 'unclear' })} reports={[]} />, {
      fetch: serve([]),
      clock: clock(),
    });
    expect(await screen.findByText('We do not know whether Luna started')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'It is printing' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'It did not start' })).toBeNull();
    expect(screen.getByText(/looks in Luna’s job history/)).toBeInTheDocument();
  });

  describe('an unclear run on a printer with a job history', () => {
    const withHistory = printer({ ...heating, capabilities: ['status', 'job_history'] });
    const unclearFor = (minutes: number) =>
      run({
        state: 'unclear',
        reachedAt: { unclear: new Date(TEST_NOW.getTime() - minutes * 60_000).toISOString() },
      });

    it('offers the answers once it stayed unclear past the give-up time and the printer is online', async () => {
      renderInApp(<RunCard printer={withHistory} run={unclearFor(6)} reports={[]} />, {
        fetch: serve([]),
        clock: clock(),
      });
      expect(await screen.findByRole('button', { name: 'It is printing' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'It did not start' })).toBeInTheDocument();
      expect(screen.getByText(/looks in Luna’s job history/)).toBeInTheDocument();
    });

    it('keeps the buttons away before the give-up time', async () => {
      renderInApp(<RunCard printer={withHistory} run={unclearFor(2)} reports={[]} />, {
        fetch: serve([]),
        clock: clock(),
      });
      await screen.findByText('We do not know whether Luna started');
      expect(screen.queryByRole('button', { name: 'It is printing' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'It did not start' })).toBeNull();
    });

    it('keeps the buttons away while the printer is offline', async () => {
      const away = printer({
        ...withHistory,
        snapshot: { ...withHistory.snapshot, connection: 'offline' },
      });
      renderInApp(<RunCard printer={away} run={unclearFor(6)} reports={[]} />, {
        fetch: serve([]),
        clock: clock(),
      });
      await screen.findByText('We do not know whether Luna started');
      expect(screen.queryByRole('button', { name: 'It is printing' })).toBeNull();
    });
  });

  it('a run that timed out shows the reason', async () => {
    const failed = run({
      state: 'ended',
      outcome: 'error',
      reason: 'the bed did not reach 60 °C in 30 min',
      reachedAt: { ended: '2026-10-26T23:42:00.000Z' },
    });
    renderInApp(<RunStatus printer={heating} />, { fetch: serve([], [failed]), clock: clock() });
    expect(await screen.findByText('The print did not start')).toBeInTheDocument();
    expect(screen.getByText(/the bed did not reach 60 °C in 30 min/)).toBeInTheDocument();
  });

  it('the history lists the last runs', async () => {
    const finished = run({ state: 'ended', outcome: 'complete' });
    renderInApp(<RunHistory printerId={LUNA} />, {
      fetch: serve([], [finished]),
      clock: clock(),
    });
    expect(await screen.findByText(/Wand handles x4, version 3/)).toBeInTheDocument();
    expect(screen.getByText('Finished')).toBeInTheDocument();
    expect(screen.getByText('4 × Wand handle: Cat wands')).toBeInTheDocument();
  });

  it('the history names the pass of a file that repeats its plate', async () => {
    const plain = run({ state: 'ended', outcome: 'complete' });
    const pass = { ...plain, id: 'run-3', loop: { id: 'run-1', pass: 3 } };
    renderInApp(<RunHistory printerId={LUNA} />, {
      fetch: serve([], [pass, { ...plain, id: 'run-0' }]),
      clock: clock(),
    });
    const rows = await screen.findAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('pass 3');
    expect(rows[1]).not.toHaveTextContent('pass');
  });

  it.each([
    ['shows Klipper’s own words', 'Hairball in the extruder', true],
    ['does not take the farm’s words for Klipper’s', 'it did not start', false],
  ])('asks the AI about a failed print and %s', async (_how, reason, shown) => {
    const failed = run({ state: 'ended', outcome: 'error', reason });
    const farm = serve([], [failed]);
    renderInApp(<RunHistory printerId={LUNA} />, {
      fetch: async (input, init) => {
        const { pathname } = new URL(new Request(input, init).url);
        if (pathname === '/api/questions')
          return Response.json({ farm: 'Whisker mini', docs: null, photos: false });
        if (pathname === '/api/auth/me')
          return Response.json(me({ permissions: [...STAFF, 'questions.ask'] }));
        return farm(input, init);
      },
      clock: clock(),
    });
    await userEvent.click(await screen.findByRole('button', { name: /^Ask AI/ }));
    await screen.findByRole('textbox', {}, { timeout: 5000 });
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByText('Klipper’s message') !== null).toBe(shown);
    expect(within(dialog).queryByText(reason) !== null).toBe(shown);
  });

  it('the history marks the print it was opened at, also one older than the list', async () => {
    const newest = run({ state: 'ended', outcome: 'complete' });
    const old = run({
      id: 'old-run',
      state: 'ended',
      outcome: 'error',
      reason: 'Move out of range',
    });
    const listed = serve([], [newest]);
    const fetch = fakeFetch((_method, path, _body, query) => {
      if (path === '/api/auth/me') return { status: 200, body: me({ permissions: STAFF }) };
      if (path === '/api/print-runs/old-run') return { status: 200, body: old };
      if (path !== '/api/print-runs') return { status: 204 };
      return { status: 200, body: query.get('open') === 'true' ? [] : [newest] };
    });
    const { unmount } = renderInApp(<RunHistory printerId={LUNA} at="old-run" />, {
      fetch,
      clock: clock(),
    });
    const row = (await screen.findByText('Move out of range')).closest('li');
    expect(row).toHaveAttribute('aria-current', 'true');
    expect(screen.getByText('Finished').closest('li')).not.toHaveAttribute('aria-current');
    unmount();
    renderInApp(<RunHistory printerId={LUNA} at={newest.id} />, { fetch: listed, clock: clock() });
    expect((await screen.findByText('Finished')).closest('li')).toHaveAttribute(
      'aria-current',
      'true',
    );
  });

  it('a one-off print in the history says no plate', async () => {
    const once = run({
      versionId: null,
      plate: null,
      allocation: [],
      path: 'calibration-cube.gcode',
      state: 'ended',
      outcome: 'complete',
    });
    renderInApp(<RunHistory printerId={LUNA} />, { fetch: serve([], [once]), clock: clock() });
    expect(await screen.findByText('calibration-cube.gcode, no plate')).toBeInTheDocument();
  });

  describe('a one-off file', () => {
    const ONE_OFF = '00000000-0000-4000-8000-0000000f0001';
    const once = (change: Partial<PrintRun> = {}) =>
      run({
        versionId: null,
        uploadId: ONE_OFF,
        uploadKept: true,
        plate: null,
        allocation: [],
        path: 'One-off/Keychain cat.gcode',
        state: 'ended',
        outcome: 'complete',
        ...change,
      });

    it('is named by its file without .gcode, with no plate, and its picture', async () => {
      renderInApp(<RunHistory printerId={LUNA} />, { fetch: serve([], [once()]), clock: clock() });
      expect(await screen.findByText('Keychain cat, no plate')).toBeInTheDocument();
      expect(screen.getByText('no parts')).toBeInTheDocument();
      expect(document.querySelector('img')).toHaveAttribute(
        'src',
        `/api/uploads/${ONE_OFF}/thumbnail`,
      );
    });

    it('offers Repeat while the farm keeps the file', async () => {
      renderInApp(<RunHistory printerId={LUNA} />, { fetch: serve([], [once()]), clock: clock() });
      expect(
        await screen.findByRole('button', { name: /^Repeat Keychain cat, no plate/ }),
      ).toBeInTheDocument();
    });

    it('keeps the row without Repeat once the file is gone', async () => {
      renderInApp(<RunHistory printerId={LUNA} />, {
        fetch: serve([], [once({ uploadKept: false })]),
        clock: clock(),
      });
      expect(await screen.findByText('Keychain cat, no plate')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Repeat/ })).toBeNull();
    });
  });

  it('the table shows Heating the bed 48/60 °C as the tile does', async () => {
    renderInApp(
      <PrinterTable
        label="Printers"
        printers={[heating]}
        now={TEST_NOW}
        where={() => ''}
        whereColumn="place"
      />,
      { fetch: serve([run()]), clock: clock() },
    );
    expect(await screen.findByText('Heating the bed 48/60 °C')).toBeInTheDocument();
  });
});

describe('the prints of an order', () => {
  const ORDER = '00000000-0000-4000-8000-000000000b02';
  const printed = run({
    printerName: 'Luna',
    state: 'ended',
    outcome: 'complete',
    allocation: [
      {
        orderId: ORDER,
        orderName: 'Cat wands',
        partId: 'handle',
        partName: 'Wand handle',
        count: 4,
      },
      {
        orderId: 'other',
        orderName: 'Scratching posts',
        partId: 'clip',
        partName: 'Feather clip',
        count: 2,
      },
    ],
  });

  it('an order lists the runs that print for it, with what it gets from each', async () => {
    renderInApp(<OrderRuns orderId={ORDER} folded={false} />, {
      fetch: serve([], [printed]),
      clock: clock(),
    });
    expect(await screen.findByText('Prints')).toBeInTheDocument();
    expect(screen.getByText('Luna')).toBeInTheDocument();
    expect(screen.getByText('4 × Wand handle: Cat wands')).toBeInTheDocument();
    expect(screen.queryByText(/Feather clip/)).toBeNull();
  });

  it('an order that is no longer live folds them into one line', async () => {
    const user = userEvent.setup();
    renderInApp(<OrderRuns orderId={ORDER} folded />, {
      fetch: serve([], [printed]),
      clock: clock(),
    });
    await user.click(await screen.findByRole('button', { name: '1 print for this order' }));
    expect(await screen.findByText('Luna')).toBeInTheDocument();
  });
});
