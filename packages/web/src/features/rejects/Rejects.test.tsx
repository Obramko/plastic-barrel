import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeFetch, me, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import type { PrintRun } from '../printing/queries.ts';
import type { RejectReasonView } from '../printing/rejectReasons.tsx';
import type { RejectStatsView } from './queries.ts';
import { RejectsView } from './RejectsView.tsx';

const clock = new FakeClock(TEST_NOW);
const BED = '00000000-0000-4000-8000-0000000000d1';
const STRINGING = '00000000-0000-4000-8000-0000000000d2';
const GONE = '00000000-0000-4000-8000-0000000000d3';
const CLIP = '00000000-0000-4000-8000-0000000000e1';
const reasons: RejectReasonView[] = [
  { id: BED, key: 'off_bed', name: null, archived: false },
  { id: STRINGING, key: 'stringing', name: null, archived: false },
  { id: GONE, key: null, name: 'Chewed by a cat', archived: true },
];
const counts = { prints: 18, rejectedPrints: 3, parts: 72, rejected: 9 };
const why = [
  { reasonId: BED, prints: 2, rejected: 8 },
  { reasonId: null, prints: 1, rejected: 1 },
];
const stats: RejectStatsView = {
  days: 30,
  ...counts,
  reasons: why,
  printers: [{ id: 'ginger', name: 'Ginger', ...counts, reasons: why }],
  plates: [{ id: 'wand', name: 'Cat wand toy', ...counts, reasons: why }],
  filaments: [{ id: '7', ...counts, reasons: why }],
};
const none: RejectStatsView = {
  ...stats,
  rejectedPrints: 0,
  rejected: 0,
  reasons: [],
  printers: [],
  plates: [],
  filaments: [],
};

/** A cleared print of four clips, three of them rejected for a reason off the list. */
const run = {
  id: 'run',
  printerId: 'ginger',
  printerName: 'Ginger',
  versionId: 'version',
  plate: { id: 'wand', name: 'Cat wand toy', versionNumber: 3 },
  source: 'manager',
  startedBy: null,
  startedByName: null,
  path: null,
  jobId: null,
  state: 'ended',
  outcome: 'complete',
  reason: null,
  yields: { [CLIP]: 4 },
  allocation: [
    { orderId: null, orderName: null, partId: CLIP, partName: 'Feather clip', count: 4 },
  ],
  slots: [],
  spoolChanges: [],
  overrides: { block: null, overBudget: false },
  rejects: { [CLIP]: 3 },
  rejectReasonId: GONE,
  excludedParts: {},
  details: null,
  reachedAt: {},
  settledAt: TEST_NOW.toISOString(),
  loop: null,
  createdAt: TEST_NOW.toISOString(),
  upload: null,
  changesPassed: 0,
  pauseChange: null,
} as unknown as PrintRun;

function serve(
  options: { stats?: RejectStatsView; permissions?: string[]; runs?: PrintRun[] } = {},
) {
  return fakeFetch((method, path, _body, query) => {
    if (path === '/api/auth/me') {
      return {
        status: 200,
        body: me({
          permissions: (options.permissions ?? [
            'rejects.view',
            'prints.reject',
            'settings.manage',
          ]) as never,
        }),
      };
    }
    if (path === '/api/reject-stats') return { status: 200, body: options.stats ?? stats };
    if (path === '/api/reject-reasons') return { status: 200, body: reasons };
    if (path === '/api/print-runs' && query.get('rejected') === 'true') {
      return { status: 200, body: options.runs ?? [] };
    }
    if (path === '/api/print-runs/run/rejects' && method === 'PUT')
      return { status: 200, body: run };
    if (path === '/api/parts') return { status: 200, body: [] };
    if (path === '/api/spoolman/filaments') {
      return {
        status: 200,
        body: { state: 'ok', filaments: [{ id: '7', name: 'Pink PLA', colourHex: 'ff88aa' }] },
      };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

const render = (fetch: ReturnType<typeof serve>) => renderInApp(<RejectsView />, { clock, fetch });

describe('the Rejects page', () => {
  it('counts the rejects of the period by reason, printer, plate and filament', async () => {
    const fetch = serve();
    render(fetch);
    expect(
      await screen.findByText('3 of 18 prints had rejects: 9 of 72 parts, 12.5 %'),
    ).toBeVisible();
    const table = await screen.findByRole('table', { name: 'Reasons for rejects' });
    await within(table).findByText('Came off the bed');
    expect(
      within(table)
        .getAllByRole('row')
        .slice(1)
        .map((row) =>
          within(row)
            .getAllByRole('cell')
            .map((cell) => cell.textContent),
        ),
    ).toEqual([
      ['Came off the bed', '2', '8'],
      ['No reason given', '1', '1'],
    ]);
    const printers = screen.getByRole('table', { name: 'Printers' });
    expect(within(printers).getByText('Came off the bed 2, No reason given 1')).toBeVisible();
    expect(within(printers).getByText('9 of 72')).toBeVisible();
    expect(await screen.findByText('Pink PLA')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Cat wand toy' })).toHaveAttribute(
      'href',
      '/plates/wand',
    );
  });

  it('says so when nothing was rejected, and hides the list from who may not edit it', async () => {
    render(serve({ stats: none, permissions: ['rejects.view'] }));
    expect(await screen.findByText('No part was rejected in this period.')).toBeVisible();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit reasons' })).toBeNull();
  });

  it('a print shows its reason, one taken off the list too, and takes another', async () => {
    const fetch = serve({ runs: [run] });
    render(fetch);
    expect(await screen.findByText('Chewed by a cat')).toBeVisible();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^Rejects of Ginger/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Chewed by a cat' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: 'Stringing' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls.find((call) => call.path === '/api/print-runs/run/rejects')?.body).toEqual(
        { rejects: { [CLIP]: 3 }, reasonId: STRINGING },
      ),
    );
  });
});

describe('editing the reasons', () => {
  const saved = (fetch: ReturnType<typeof serve>) =>
    fetch.calls.find((call) => call.path === '/api/reject-reasons' && call.method === 'PUT')?.body;

  it('renames, adds, moves and removes, and leaves an untouched name translated', async () => {
    const fetch = serve();
    render(fetch);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Edit reasons' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Move Stringing up' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add a reason' }));
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.keyboard('stringing');
    expect(within(dialog).getByText('This reason is on the list already.')).toBeVisible();
    await user.clear(within(dialog).getByRole('textbox', { name: 'Reason 3' }));
    await user.type(within(dialog).getByRole('textbox', { name: 'Reason 3' }), 'Full of fur');
    await user.click(within(dialog).getByRole('button', { name: 'Remove Came off the bed' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(saved(fetch)).toEqual({
        reasons: [{ id: STRINGING, name: null }, { name: 'Full of fur' }],
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
