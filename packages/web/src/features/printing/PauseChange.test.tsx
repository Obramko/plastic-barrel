import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeFetch, me, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { attentionList } from '../farm/attention.ts';
import { PrinterTile } from '../farm/PrinterTile.tsx';
import type { PrintRun } from './queries.ts';
import { RunStatus } from './RunStatus.tsx';

const LUNA = '00000000-0000-4000-8000-00000000aaaa';
const STAFF = ['printers.view', 'prints.start'];
const PINK = '00000000-0000-4000-8000-00000000bbbb';

const atChange = (change: Partial<PrintRun> = {}): PrintRun => ({
  id: '00000000-0000-4000-8000-000000000001',
  printerId: LUNA,
  printerName: 'Luna',
  versionId: null,
  uploadId: null,
  uploadKept: false,
  plate: { id: PINK, name: 'Laser mouse shells x8', versionNumber: 2 },
  source: 'manager',
  startedBy: null,
  startedByName: null,
  path: 'Laser mouse shells x8 v2.gcode',
  jobId: null,
  state: 'paused',
  outcome: null,
  loop: null,
  reason: null,
  stopCause: null,
  yields: {},
  rejects: {},
  rejectReasonId: null,
  excludedParts: {},
  details: null,
  allocation: [],
  slots: [],
  overrides: { block: null, overBudget: false },
  reachedAt: { paused: TEST_NOW.toISOString() },
  settledAt: null,
  createdAt: TEST_NOW.toISOString(),
  upload: null,
  changesPassed: 0,
  spoolChanges: [],
  pauseChange: {
    index: 0,
    total: 2,
    toSlot: 1,
    profile: { id: PINK, name: 'Cat PLA Pink', material: 'PLA' },
    roles: ['ears'],
    grams: 45,
  },
  ...change,
});

const paused = printer({ id: LUNA, name: 'Luna', state: 'paused' });

/** The run each spool list was asked for, in order; null for none. */
const listedFor: Array<string | null> = [];

function serve(runs: PrintRun[], sent: unknown[] = []) {
  return fakeFetch((method, path, body, query) => {
    if (path === '/api/auth/me') return { status: 200, body: me({ permissions: STAFF }) };
    if (path === '/api/print-runs') {
      return { status: 200, body: query.get('open') === 'true' ? runs : [] };
    }
    if (path === '/api/spools') {
      listedFor.push(query.get('runId'));
      const spool = {
        id: '57',
        filament: {
          id: '12',
          name: 'Cat PLA Pink',
          vendor: 'Whisker Works',
          material: 'PLA',
          colourHex: '#FF88AA',
          multiColourHexes: null,
          multiColourKind: null,
          namedColour: 'pink',
        },
        remainingG: 820,
        state: 'started',
        link: 'linked',
        printer: null,
      };
      return {
        status: 200,
        body: {
          spoolman: 'available',
          total: 1,
          found: 1,
          linked: { count: 1, spools: [spool] },
          other: { count: 0, spools: [] },
          colours: [],
        },
      };
    }
    if (path === '/api/filament-profiles') return { status: 200, body: [] };
    if (method === 'POST' && path.endsWith('/not-a-change')) {
      sent.push('not-a-change');
      return { status: 204 };
    }
    if (method === 'POST' && path.endsWith('/resume')) {
      sent.push('resume');
      return { status: 204 };
    }
    if (method === 'POST' && path.endsWith('/next-spool')) {
      sent.push(body);
      return { status: 204 };
    }
    return { status: 204 };
  });
}

const clock = () => new FakeClock(TEST_NOW);

describe('load filament at a pause change', () => {
  it('the tile says what to load', async () => {
    renderInApp(<PrinterTile printer={paused} now={TEST_NOW} />, {
      fetch: serve([atChange()]),
      clock: clock(),
    });
    expect(await screen.findByText('Cat PLA Pink: ears')).toBeInTheDocument();
    expect(screen.getByText('Load filament')).toBeInTheDocument();
    expect(screen.getByText('Load Cat PLA Pink for ears')).toBeInTheDocument();
  });

  it('a printer at a change belongs in Load filament, whatever its sensor says', () => {
    const waiting = { ...paused, waitingSince: TEST_NOW.toISOString() };
    expect(attentionList([waiting], TEST_NOW, new Set([LUNA]))[0]?.reason).toBe('filament_change');
    expect(attentionList([waiting], TEST_NOW)[0]?.reason).toBe('paused');
  });

  it('the printer page says what to load, which change it is and how much', async () => {
    renderInApp(<RunStatus printer={paused} />, { fetch: serve([atChange()]), clock: clock() });
    expect(
      await screen.findByRole('heading', { name: 'Load Cat PLA Pink for ears' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Change 1 of 2/)).toBeInTheDocument();
    expect(screen.getByText(/45 g/)).toBeInTheDocument();
  });

  it('picking a spool records the change', async () => {
    const sent: unknown[] = [];
    const user = userEvent.setup();
    renderInApp(<RunStatus printer={paused} />, {
      fetch: serve([atChange()], sent),
      clock: clock(),
    });
    await user.click(await screen.findByRole('button', { name: 'Pick the spool' }));
    await user.click(await screen.findByRole('radio', { name: /Cat PLA Pink/ }));
    await user.click(screen.getByRole('button', { name: 'Use this spool' }));
    await waitFor(() => expect(sent).toEqual([{ spoolId: '57' }]));
    // The list is for the paused print, so it offers its compatible spools first.
    expect(listedFor.at(-1)).toBe(atChange().id);
  });

  it('resuming from the page asks first, then sends it', async () => {
    const user = userEvent.setup();
    const sent: unknown[] = [];
    renderInApp(<RunStatus printer={paused} />, {
      fetch: serve([atChange()], sent),
      clock: clock(),
    });
    await user.click(await screen.findByRole('button', { name: 'Resume the print' }));
    expect(sent).toEqual([]);
    expect(await screen.findByText(/The filament must be in/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(sent).toEqual(['resume']));
  });

  it('a person can say the pause is no change', async () => {
    const user = userEvent.setup();
    const sent: unknown[] = [];
    renderInApp(<RunStatus printer={paused} />, {
      fetch: serve([atChange()], sent),
      clock: clock(),
    });
    expect(
      await screen.findByText('Paused it yourself, to look at the print?'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'This is not a change' }));
    await waitFor(() => expect(sent).toEqual(['not-a-change']));
  });

  it('a spool already picked says so and can be changed', async () => {
    const picked = atChange({
      spoolChanges: [
        {
          slot: 1,
          at: TEST_NOW.toISOString(),
          spoolId: '57',
          filamentId: '12',
          manual: null,
        },
      ],
    });
    renderInApp(<RunStatus printer={paused} />, { fetch: serve([picked]), clock: clock() });
    expect(await screen.findByText(/Spool №57 is recorded/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pick another spool' })).toBeInTheDocument();
  });

  it('someone who may not start prints sees what to load and no picker', async () => {
    const fetch = fakeFetch((_method, path, _body, query) => {
      if (path === '/api/auth/me')
        return { status: 200, body: me({ permissions: ['printers.view'] }) };
      if (path === '/api/print-runs') {
        return { status: 200, body: query.get('open') === 'true' ? [atChange()] : [] };
      }
      return { status: 204 };
    });
    renderInApp(<RunStatus printer={paused} />, { fetch, clock: clock() });
    await screen.findByRole('heading', { name: 'Load Cat PLA Pink for ears' });
    expect(screen.queryByRole('button', { name: 'Pick the spool' })).not.toBeInTheDocument();
  });
});
