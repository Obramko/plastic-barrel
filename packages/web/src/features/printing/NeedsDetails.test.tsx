import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Me } from '../../app/api.ts';
import { fakeFetch, me, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { NeedsDetailsView } from './NeedsDetails.tsx';
import { NeedsDetailsBadge } from './NeedsDetailsBadge.tsx';
import type { PrintRun } from './queries.ts';
import { RunHistory } from './RunHistory.tsx';

const clock = new FakeClock(TEST_NOW);

const CLIP_A = '00000000-0000-4000-8000-0000000000e1';
const CLIP_B = '00000000-0000-4000-8000-0000000000e2';
const VERSION = '00000000-0000-4000-8000-0000000000f1';
const PLATE = '00000000-0000-4000-8000-0000000000f2';
const PINK = 'spoolman-1';
const KEY = `role-body=${PINK}`;

const operator = me({ username: 'tabby', permissions: ['printers.view', 'prints.reject'] });
const viewer = me({ username: 'pepper', permissions: ['printers.view'] });

const parts = [
  { id: CLIP_A, name: 'Feather clip A', imageId: null, roles: [{ id: 'role-body', name: 'body' }] },
  { id: CLIP_B, name: 'Feather clip B', imageId: null, roles: [{ id: 'role-body', name: 'body' }] },
];

const filaments = {
  total: 1,
  filaments: [
    {
      id: PINK,
      name: 'Pink PLA',
      vendor: null,
      material: 'PLA',
      colourHex: '#ff88cc',
      multiColourHexes: null,
      multiColourKind: null,
      namedColour: null,
    },
  ],
};

/** A settled print of the cat wand toy plate: six of each feather clip, waiting for details. */
function run(
  id: string,
  printerName: string,
  createdAt: string,
  overrides: Partial<PrintRun> = {},
): PrintRun {
  return {
    id,
    printerId: `printer-${printerName}`,
    printerName,
    versionId: VERSION,
    plate: { id: PLATE, name: 'Cat wand toy', versionNumber: 3 },
    source: 'manager',
    startedBy: null,
    startedByName: null,
    path: null,
    jobId: null,
    state: 'ended',
    outcome: 'complete',
    reason: null,
    yields: { [CLIP_A]: 6, [CLIP_B]: 6 },
    allocation: [
      {
        orderId: 'order',
        orderName: 'Cat wands',
        batchId: 'batch',
        batchNumber: 2,
        partId: CLIP_A,
        partName: 'Feather clip A',
        count: 6,
      },
      {
        orderId: 'order',
        orderName: 'Cat wands',
        batchId: 'batch',
        batchNumber: 2,
        partId: CLIP_B,
        partName: 'Feather clip B',
        count: 6,
      },
    ],
    slots: [{ slot: 0, spoolId: null, filamentId: PINK, manual: null }],
    spoolChanges: [],
    overrides: { block: null, overBudget: false },
    rejects: {},
    excludedParts: {},
    details: 'needs_details',
    reachedAt: {},
    settledAt: createdAt,
    createdAt,
    upload: null,
    changesPassed: 0,
    pauseChange: null,
    ...overrides,
  } as PrintRun;
}

const mittens = run('run-mittens', 'Mittens', '2026-10-26T18:10:00.000Z');
const whiskers = run('run-whiskers', 'Whiskers', '2026-10-26T19:40:00.000Z');
const luna = run('run-luna', 'Luna', '2026-10-26T21:05:00.000Z', { details: 'check_rejects' });

const PILE = [
  { partId: CLIP_A, filamentKey: KEY, printed: 18 },
  { partId: CLIP_B, filamentKey: KEY, printed: 18 },
];

interface RecountBody {
  runIds: string[];
  rows: Array<{ partId: string; filamentKey: string; rejected?: number; good?: number }>;
  preview: boolean;
}

/** The spread the server would answer: each run takes its share of the rejects of a part, evenly. */
function spreadOf(body: RecountBody) {
  const spread: Record<string, Record<string, number>> = {};
  for (const id of body.runIds) spread[id] = {};
  for (const row of PILE) {
    const asked = body.rows.find((candidate) => candidate.partId === row.partId);
    const rejected = asked?.rejected ?? (asked?.good === undefined ? 0 : row.printed - asked.good);
    for (const id of body.runIds) {
      (spread[id] as Record<string, number>)[row.partId] = Math.floor(
        rejected / body.runIds.length,
      );
    }
  }
  return { rows: PILE, spread };
}

interface Served {
  user?: Me;
  runs?: PrintRun[];
  recount?: (body: RecountBody) => { status: number; body: unknown };
  onRejects?: (id: string, body: unknown) => { status: number; body: unknown };
  onAllGood?: (id: string) => { status: number; body: unknown };
}

function serve(options: Served = {}) {
  return fakeFetch((method, path, body, query) => {
    if (path === '/api/auth/me') return { status: 200, body: options.user ?? operator };
    if (path === '/api/print-runs' && query.get('details') === 'any') {
      return { status: 200, body: options.runs ?? [luna, whiskers, mittens] };
    }
    if (path === '/api/print-runs/details-count') {
      return { status: 200, body: { count: (options.runs ?? [luna, whiskers, mittens]).length } };
    }
    if (path === '/api/print-runs/recount') {
      const sent = body as RecountBody;
      if (options.recount !== undefined) return options.recount(sent);
      return { status: 200, body: spreadOf(sent) };
    }
    const rejects = /^\/api\/print-runs\/([^/]+)\/rejects$/.exec(path);
    if (rejects !== null && method === 'PUT' && options.onRejects !== undefined) {
      return options.onRejects(rejects[1] as string, body);
    }
    const allGood = /^\/api\/print-runs\/([^/]+)\/all-good$/.exec(path);
    if (allGood !== null && method === 'POST') {
      return (options.onAllGood ?? (() => ({ status: 200, body: {} })))(allGood[1] as string);
    }
    if (path === '/api/parts') return { status: 200, body: parts };
    if (path === '/api/named-colours') return { status: 200, body: [] };
    if (path === '/api/spoolman/filaments') return { status: 200, body: filaments };
    return { status: 404, body: { error: 'Not found' } };
  });
}

/**
 * Holds back the answer of every recount request `hold` picks, until the test releases it, and
 * records each request the moment it arrives.
 */
function gated(inner: ReturnType<typeof serve>, hold: (body: RecountBody) => boolean) {
  const seen: RecountBody[] = [];
  const waiting: Array<{ body: RecountBody; release: () => void }> = [];
  const fn = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    if (new URL(request.url).pathname === '/api/print-runs/recount') {
      const body = JSON.parse(await request.clone().text()) as RecountBody;
      seen.push(body);
      if (hold(body)) {
        await new Promise<void>((release) => waiting.push({ body, release }));
      }
    }
    return inner(request);
  };
  return Object.assign(fn, { seen, waiting, calls: inner.calls }) as typeof fetch & {
    seen: RecountBody[];
    waiting: typeof waiting;
    calls: typeof inner.calls;
  };
}

function recountCalls(fetch: ReturnType<typeof serve>) {
  return fetch.calls.filter((call) => call.path === '/api/print-runs/recount');
}

describe('the needs details page', () => {
  it('the list ticks every run that needs details', async () => {
    const user = userEvent.setup();
    renderInApp(<NeedsDetailsView />, { clock, fetch: serve() });
    const rows = await screen.findAllByRole('checkbox');
    expect(rows).toHaveLength(3);
    for (const box of rows) expect(box).toBeChecked();
    // Two wait for numbers and one is a recovered run to check.
    expect(screen.getByText('3 prints: 2 wait for numbers, 1 to check')).toBeVisible();
    expect(screen.getByText('3 of 3 ticked')).toBeVisible();
    // Oldest first, as the preview gives ties to the oldest.
    const names = screen.getAllByRole('listitem').map((item) => item.getAttribute('aria-label'));
    expect(names.slice(0, 3)).toEqual(['Mittens', 'Whiskers', 'Luna']);
    // Both marks are named, the recovered one apart from the one that waits for numbers.
    expect(within(screen.getByRole('listitem', { name: 'Mittens' })).getByText(/some rejected/i));
    expect(
      within(screen.getByRole('listitem', { name: 'Luna' })).getByText(/check the rejects/i),
    ).toBeVisible();
    await user.click(screen.getByRole('checkbox', { name: /Luna/ }));
    expect(screen.getByText('2 of 3 ticked')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save rejects for 2 prints' })).toBeDisabled();
  });

  it('a recovered run shows All good', async () => {
    const user = userEvent.setup();
    const seen: string[] = [];
    const fetch = serve({
      onAllGood: (id) => {
        seen.push(id);
        return { status: 200, body: {} };
      },
    });
    renderInApp(<NeedsDetailsView />, { clock, fetch });
    const recovered = await screen.findByRole('listitem', { name: 'Luna' });
    // Only a run to check has it: a run that waits for numbers needs them, not a word.
    for (const name of ['Mittens', 'Whiskers']) {
      expect(
        within(screen.getByRole('listitem', { name })).queryByRole('button', { name: /All good/ }),
      ).toBeNull();
    }
    await user.click(within(recovered).getByRole('button', { name: /^All good, Luna/ }));
    await waitFor(() => expect(seen).toEqual(['run-luna']));
    // It only removes the mark: no dialog opens, and the recount still lists the other runs.
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a refused All good says why on its row', async () => {
    const user = userEvent.setup();
    const fetch = serve({
      onAllGood: () => ({
        status: 409,
        body: { error: 'no mark', code: 'no_details_mark' },
      }),
    });
    renderInApp(<NeedsDetailsView />, { clock, fetch });
    const recovered = await screen.findByRole('listitem', { name: 'Luna' });
    await user.click(within(recovered).getByRole('button', { name: /^All good, Luna/ }));
    expect(await within(recovered).findByRole('alert')).toBeVisible();
  });

  it('the preview shows what each run gets', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderInApp(<NeedsDetailsView />, { clock, fetch });
    const row = await screen.findByRole('group', { name: /Feather clip A/ });
    expect(within(row).getByText('Feather clip A')).toBeVisible();
    expect(await within(row).findByText(', Pink PLA')).toBeVisible();
    await user.click(within(row).getByRole('textbox'));
    await user.keyboard('6');
    const table = await screen.findByRole('table', { name: 'What each print gets' });
    await waitFor(() => {
      const gets = within(table).getAllByRole('row').slice(1);
      expect(gets).toHaveLength(3);
      // 6 rejected of A over 3 runs, none of B: two rejected of the twelve each print makes.
      for (const line of gets) expect(within(line).getAllByRole('cell')).toHaveLength(5);
      expect(within(gets[0] as HTMLElement).getByRole('cell', { name: '2' })).toBeVisible();
    });
    // Every row the pile lists goes with the request: the unfilled one as zero rejects.
    await waitFor(() => {
      const last = recountCalls(fetch).at(-1)?.body as RecountBody;
      expect(last.preview).toBe(true);
      expect(last.rows).toEqual([
        { partId: CLIP_A, filamentKey: KEY, rejected: 6 },
        { partId: CLIP_B, filamentKey: KEY, rejected: 0 },
      ]);
    });
  });

  it('entering a good count works', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderInApp(<NeedsDetailsView />, { clock, fetch });
    const row = await screen.findByRole('group', { name: /Feather clip A/ });
    await user.click(within(row).getByRole('radio', { name: 'Good' }));
    await user.click(within(row).getByRole('textbox'));
    await user.keyboard('15');
    expect(await within(row).findByText('3 rejected, 15 good')).toBeVisible();
    const save = screen.getByRole('button', { name: 'Save rejects for 3 prints' });
    // The numbers are sent for a preview first; saving waits until that answer is in.
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    await waitFor(() => {
      const saved = recountCalls(fetch).find((call) => (call.body as RecountBody).preview === false)
        ?.body as RecountBody;
      expect(saved.runIds.sort()).toEqual(['run-luna', 'run-mittens', 'run-whiskers']);
      expect(saved.rows).toEqual([
        { partId: CLIP_A, filamentKey: KEY, good: 15 },
        { partId: CLIP_B, filamentKey: KEY, rejected: 0 },
      ]);
    });
  });

  it('a refused row is named', async () => {
    const user = userEvent.setup();
    const fetch = serve({
      recount: (body) =>
        body.rows.some((row) => (row.rejected ?? 0) > 0)
          ? {
              status: 400,
              body: {
                error: 'refused',
                code: 'recount_row_invalid',
                message: `Row for part ${CLIP_B} (filament ${KEY}): 9 rejected parts of 4 printed is not possible; nothing was changed.`,
              },
            }
          : { status: 200, body: spreadOf(body) },
    });
    renderInApp(<NeedsDetailsView />, { clock, fetch });
    const rowA = await screen.findByRole('group', { name: /Feather clip A/ });
    const rowB = screen.getByRole('group', { name: /Feather clip B/ });
    await user.click(within(rowB).getByRole('textbox'));
    await user.keyboard('2');
    const refusal = await within(rowB).findByText(/do not fit what the ticked prints made/);
    expect(refusal).toBeVisible();
    expect(within(rowA).queryByText(/do not fit/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Save rejects for 3 prints' })).toBeDisabled();
  });

  it('more rejects than were printed is refused on the row, and nothing is asked', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderInApp(<NeedsDetailsView />, { clock, fetch });
    const row = await screen.findByRole('group', { name: /Feather clip A/ });
    await waitFor(() => expect(recountCalls(fetch)).toHaveLength(1));
    await user.click(within(row).getByRole('textbox'));
    await user.keyboard('70');
    expect(
      await within(row).findByText(/70 is more than the ticked prints made: 18/),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save rejects for 3 prints' })).toBeDisabled();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(recountCalls(fetch)).toHaveLength(1);
  });

  it('saving waits for the preview of the numbers typed', async () => {
    const user = userEvent.setup();
    // Only a preview with a typed number is held back; the pile answers at once.
    const fetch = gated(serve(), (body) => body.rows.some((row) => (row.rejected ?? 0) > 0));
    renderInApp(<NeedsDetailsView />, { clock, fetch });
    const row = await screen.findByRole('group', { name: /Feather clip A/ });
    const save = screen.getByRole('button', { name: 'Save rejects for 3 prints' });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(within(row).getByRole('textbox'));
    await user.keyboard('6');
    // Typing alone, and then the request on its way, both leave saving off.
    expect(save).toBeDisabled();
    await waitFor(() => expect(fetch.waiting).toHaveLength(1));
    expect(fetch.waiting[0]?.body.rows[0]).toEqual({
      partId: CLIP_A,
      filamentKey: KEY,
      rejected: 6,
    });
    expect(save).toBeDisabled();
    fetch.waiting[0]?.release();
    await waitFor(() => expect(save).toBeEnabled());
  });

  it('unticking a run asks again for the runs that are left, and saving waits', async () => {
    const user = userEvent.setup();
    // Everything about two runs is held back; the answers about all three come at once.
    const fetch = gated(serve(), (body) => body.runIds.length === 2);
    renderInApp(<NeedsDetailsView />, { clock, fetch });
    const row = await screen.findByRole('group', { name: /Feather clip A/ });
    const save = screen.getByRole('button', { name: 'Save rejects for 3 prints' });
    await user.click(within(row).getByRole('textbox'));
    await user.keyboard('6');
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(screen.getByRole('checkbox', { name: /Luna/ }));
    const without = ['run-mittens', 'run-whiskers'];
    // The pile of the two that are left is asked first; saving stays off until it, and the preview
    // of the same numbers over those two, are answered.
    await waitFor(() => expect(fetch.waiting).toHaveLength(1));
    expect(fetch.waiting[0]?.body.runIds.sort()).toEqual(without);
    expect(fetch.waiting[0]?.body.rows).toEqual([]);
    const save2 = screen.getByRole('button', { name: 'Save rejects for 2 prints' });
    expect(save2).toBeDisabled();
    fetch.waiting[0]?.release();
    await waitFor(() => expect(fetch.waiting).toHaveLength(2));
    expect(fetch.waiting[1]?.body.runIds.sort()).toEqual(without);
    expect(fetch.waiting[1]?.body.rows[0]).toEqual({
      partId: CLIP_A,
      filamentKey: KEY,
      rejected: 6,
    });
    expect(save2).toBeDisabled();
    fetch.waiting[1]?.release();
    await waitFor(() => expect(save2).toBeEnabled());
  });

  it('a refusal at save time stays on its row until that row changes', async () => {
    const user = userEvent.setup();
    const fetch = serve({
      recount: (body) =>
        body.preview
          ? { status: 200, body: spreadOf(body) }
          : {
              status: 400,
              body: {
                error: 'refused',
                code: 'recount_row_invalid',
                message: `Row for part ${CLIP_B} (filament ${KEY}): too many; nothing was changed.`,
              },
            },
    });
    renderInApp(<NeedsDetailsView />, { clock, fetch });
    const rowB = await screen.findByRole('group', { name: /Feather clip B/ });
    const save = screen.getByRole('button', { name: 'Save rejects for 3 prints' });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    expect(await within(rowB).findByText(/do not fit what the ticked prints made/)).toBeVisible();
    // The refusal is not repeated by pressing again; changing the row clears it.
    await waitFor(() => expect(save).toBeDisabled());
    await user.click(within(rowB).getByRole('textbox'));
    await user.keyboard('1');
    await waitFor(() => expect(within(rowB).queryByText(/do not fit/)).toBeNull());
    await waitFor(() => expect(save).toBeEnabled());
  });

  it('without prints.reject the page only lists the runs', async () => {
    renderInApp(<NeedsDetailsView />, { clock, fetch: serve({ user: viewer }) });
    expect(await screen.findByRole('listitem', { name: 'Mittens' })).toBeVisible();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /Save rejects/ })).toBeNull();
    expect(screen.getByText(/needs the “Reject parts of a print” permission/)).toBeVisible();
  });

  it('says so when no run waits for details', async () => {
    renderInApp(<NeedsDetailsView />, { clock, fetch: serve({ runs: [] }) });
    expect(await screen.findByText('No prints need details.')).toBeVisible();
  });
});

describe('the menu badge', () => {
  it('counts the runs that carry a mark', async () => {
    renderInApp(<NeedsDetailsBadge placement="side" />, { clock, fetch: serve() });
    expect(await screen.findByText(', 3 prints need details')).toBeInTheDocument();
  });
});

describe('rejects of a run in history', () => {
  const settled = run('run-old', 'Mittens', '2026-10-25T18:10:00.000Z', {
    details: null,
    rejects: { [CLIP_A]: 1 },
    excludedParts: {},
  });

  it('changing rejects on an old run asks for prints.reject', async () => {
    const user = userEvent.setup();
    const puts: unknown[] = [];
    // Without the permission the number is read, not changed.
    const first = renderInApp(<RunHistory printerId="printer-Mittens" />, {
      clock,
      fetch: serveHistory(viewer),
    });
    expect(await screen.findByText('Feather clip A: 1 rejected')).toBeVisible();
    expect(screen.queryByRole('button', { name: /rejects/i })).toBeNull();
    first.unmount();

    renderInApp(<RunHistory printerId="printer-Mittens" />, {
      clock,
      fetch: serveHistory(operator, (_id, body) => {
        puts.push(body);
        return { status: 200, body: { ...settled, rejects: {} } };
      }),
    });
    await user.click(await screen.findByRole('button', { name: /^Rejects of Mittens, / }));
    const dialog = await screen.findByRole('dialog');
    const clip = within(dialog).getByRole('textbox', { name: /Rejected Feather clip A/ });
    expect(clip).toHaveValue('1');
    await user.click(
      within(dialog).getByRole('button', { name: 'One fewer rejected Feather clip A' }),
    );
    expect(clip).toHaveValue('0');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toEqual([{ rejects: {} }]));
  });

  it('a run that failed has nothing to enter', async () => {
    const failed = run('run-failed', 'Mittens', '2026-10-25T18:10:00.000Z', {
      details: null,
      outcome: 'error',
      allocation: [],
      yields: {},
    });
    renderInApp(<RunHistory printerId="printer-Mittens" />, {
      clock,
      fetch: serveHistory(operator, undefined, [failed]),
    });
    expect(await screen.findByText('nothing to enter')).toBeVisible();
    expect(screen.queryByRole('button', { name: /rejects/i })).toBeNull();
  });

  function serveHistory(user: Me, onRejects?: Served['onRejects'], runs: PrintRun[] = [settled]) {
    return fakeFetch((method, path, body, query) => {
      if (path === '/api/auth/me') return { status: 200, body: user };
      if (path === '/api/print-runs' && query.get('printerId') !== null) {
        return { status: 200, body: runs };
      }
      const rejects = /^\/api\/print-runs\/([^/]+)\/rejects$/.exec(path);
      if (rejects !== null && method === 'PUT' && onRejects !== undefined) {
        return onRejects(rejects[1] as string, body);
      }
      if (path === '/api/parts') return { status: 200, body: parts };
      return { status: 404, body: { error: 'Not found' } };
    });
  }
});
