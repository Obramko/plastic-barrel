import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Me, PrinterView } from '../../app/api.ts';
import { fakeFetch, me, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import type { AttentionItem } from '../farm/attention.ts';
import { NeedsYou } from '../farm/NeedsYou.tsx';
import { PrinterTile } from '../farm/PrinterTile.tsx';
import { PRINT_RUNS_KEY, type PrintRun } from './queries.ts';
import type { RejectReasonView } from './rejectReasons.tsx';

const clock = new FakeClock(TEST_NOW);

const MITTENS = '00000000-0000-4000-8000-000000000001';
const WHISKERS = '00000000-0000-4000-8000-000000000002';
const LUNA = '00000000-0000-4000-8000-000000000003';
const CLIP_A = '00000000-0000-4000-8000-0000000000e1';
const CLIP_B = '00000000-0000-4000-8000-0000000000e2';
const VERSION = '00000000-0000-4000-8000-0000000000f1';
const PLATE = '00000000-0000-4000-8000-0000000000f2';

const operator = me({
  permissions: ['printers.view', 'printers.operate', 'prints.start', 'prints.reject'],
});
const clearOnly = me({ permissions: ['printers.view', 'printers.operate', 'prints.reject'] });
const noNumbers = me({ permissions: ['printers.view', 'printers.operate', 'prints.start'] });

function waitingPrinter(id: string, name: string): PrinterView {
  return printer({
    id,
    name,
    place: null,
    state: 'awaiting_clear',
    waitingSince: TEST_NOW.toISOString(),
  });
}

const mittens = waitingPrinter(MITTENS, 'Mittens');
const whiskers = waitingPrinter(WHISKERS, 'Whiskers');
const luna = waitingPrinter(LUNA, 'Luna');

/** The run waiting on a printer: a cat wand toy plate, six of each feather clip. */
function run(printerId: string, overrides: Partial<PrintRun> = {}): PrintRun {
  return {
    id: `run-of-${printerId}`,
    printerId,
    printerName: 'Mittens',
    versionId: VERSION,
    plate: { id: PLATE, name: 'Cat wand toy', versionNumber: 3 },
    source: 'web',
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
        partId: CLIP_A,
        partName: 'Feather clip A',
        count: 6,
      },
      {
        orderId: 'order',
        orderName: 'Cat wands',
        partId: CLIP_B,
        partName: 'Feather clip B',
        count: 6,
      },
    ],
    slots: [],
    spoolChanges: [],
    overrides: { block: null, overBudget: false },
    rejects: {},
    excludedParts: {},
    details: null,
    reachedAt: { printing: TEST_NOW.toISOString() },
    settledAt: null,
    loop: null,
    createdAt: TEST_NOW.toISOString(),
    upload: null,
    changesPassed: 0,
    pauseChange: null,
    ...overrides,
  } as PrintRun;
}

const BED = '00000000-0000-4000-8000-0000000000d1';
const CHEWED = '00000000-0000-4000-8000-0000000000d2';
const OLD = '00000000-0000-4000-8000-0000000000d3';
const reasons: RejectReasonView[] = [
  { id: BED, key: 'off_bed', name: null, archived: false },
  { id: CHEWED, key: null, name: 'Chewed by a cat', archived: false },
  { id: OLD, key: 'stringing', name: null, archived: true },
];

interface Served {
  user?: Me;
  printers?: PrinterView[];
  runs?: PrintRun[];
  /** While `on` is true the list of waiting runs fails with a server error. */
  listFails?: { on: boolean };
  /** The farm's reasons for rejects; none by default, so nobody is asked. */
  reasons?: RejectReasonView[];
  /** What giving a reason alone answers; the default takes it. */
  reasonAnswer?: { status: number; body: unknown };
  /** The switch of auto starts; left out, its answer fails and nobody knows who starts next. */
  autoStarts?: 'on' | 'off';
  /** What the clear answers; the default clears everything and repeats nothing. */
  clear?: (body: { printers: Array<{ id: string; outcome?: string }> }) => {
    status: number;
    body: unknown;
  };
}

function serve(options: Served = {}) {
  const printers = options.printers ?? [mittens];
  return fakeFetch((method, path, body, query) => {
    if (path === '/api/auth/me') return { status: 200, body: options.user ?? operator };
    if (path === '/api/printers' && method === 'GET') return { status: 200, body: printers };
    if (path === '/api/print-runs' && query.get('waiting') === 'true') {
      if (options.listFails?.on === true) return { status: 500, body: { error: 'Boom' } };
      return { status: 200, body: options.runs ?? [run(MITTENS)] };
    }
    if (path === '/api/reject-reasons') return { status: 200, body: options.reasons ?? [] };
    if (path.endsWith('/reject-reason')) return options.reasonAnswer ?? { status: 200, body: {} };
    if (path === '/api/parts') return { status: 200, body: [] };
    if (path === '/api/scheduler/mode' && options.autoStarts !== undefined) {
      return { status: 200, body: { mode: options.autoStarts, changedAt: null, changedBy: null } };
    }
    if (path === '/api/scheduler/next') return { status: 200, body: { decisions: [] } };
    if (path === '/api/hold') return { status: 200, body: { hold: null } };
    if (path === '/api/printers/plate-cleared') {
      const sent = body as { printers: Array<{ id: string; outcome?: string }> };
      if (options.clear !== undefined) return options.clear(sent);
      const ids = sent.printers.map(({ id }) => id);
      return {
        status: 200,
        body: {
          printers: printers
            .filter((view) => ids.includes(view.id))
            .map((view) => ({ ...view, state: 'idle', waitingSince: null })),
          repeats: [],
        },
      };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function item(view: PrinterView): AttentionItem {
  return {
    printer: view,
    reason: 'finished',
    since: TEST_NOW,
    overrunS: null,
    coolingUntil: null,
    emptyTools: [],
  };
}

function renderRows(fetch: ReturnType<typeof serve>, views: PrinterView[] = [mittens]) {
  return renderInApp(<NeedsYou items={views.map(item)} places={[]} now={TEST_NOW} canOperate />, {
    clock,
    fetch,
  });
}

const cleared = (fetch: ReturnType<typeof serve>) =>
  fetch.calls.filter((call) => call.path === '/api/printers/plate-cleared').map((c) => c.body);

/** Waits until the waiting runs have been read: before that the buttons are disabled. */
async function loaded(name = 'Mittens') {
  const main = await screen.findByRole('button', { name: `Mark ${name} as cleared` });
  await waitFor(() => expect(main).toBeEnabled());
  return main;
}

/** The menu exists only once the waiting run is known. */
async function split(name = 'Mittens') {
  const more = await screen.findByRole('button', { name: `More ways to clear ${name}` });
  return { main: screen.getByRole('button', { name: `Mark ${name} as cleared` }), more };
}

async function chooseWay(user: ReturnType<typeof userEvent.setup>, way: string, name = 'Mittens') {
  await user.click((await split(name)).more);
  await user.click(await screen.findByRole('menuitem', { name: new RegExp(way) }));
}

describe('clearing a plate with an outcome', () => {
  it('a plain press clears with every part good, naming the run that waits', async () => {
    const fetch = serve();
    renderRows(fetch);
    const user = userEvent.setup();
    await user.click(await loaded());
    await waitFor(() =>
      expect(cleared(fetch)).toEqual([{ printers: [{ id: MITTENS, runId: `run-of-${MITTENS}` }] }]),
    );
  });

  it('All rejected clears without parts', async () => {
    const fetch = serve();
    renderRows(fetch);
    await chooseWay(userEvent.setup(), 'All rejected');
    await waitFor(() =>
      expect(cleared(fetch)).toEqual([
        { printers: [{ id: MITTENS, runId: `run-of-${MITTENS}`, outcome: 'all_rejected' }] },
      ]),
    );
  });

  it('All rejected asks why once the plate is cleared, and one tap answers', async () => {
    const fetch = serve({ reasons });
    renderRows(fetch);
    const user = userEvent.setup();
    await chooseWay(user, 'All rejected');
    const dialog = await screen.findByRole('dialog', { name: 'Why were they rejected?' });
    expect(cleared(fetch)).toHaveLength(1);
    expect(within(dialog).queryByRole('button', { name: 'Stringing' })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Chewed by a cat' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      fetch.calls
        .filter((call) => call.path.endsWith('/reject-reason'))
        .map(({ path, body }) => [path, body]),
    ).toEqual([[`/api/print-runs/run-of-${MITTENS}/reject-reason`, { reasonId: CHEWED }]]);
  });

  it('the question why can be skipped, and says when the reason was not taken', async () => {
    const fetch = serve({
      reasons,
      reasonAnswer: {
        status: 400,
        body: { error: 'x', code: 'reject_reason_not_found', message: 'x' },
      },
    });
    renderRows(fetch);
    const user = userEvent.setup();
    await chooseWay(user, 'All rejected');
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Came off the bed' }));
    expect(await within(dialog).findByText(/no longer on the list/)).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Skip' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('counted rejects take a reason that a second tap takes back', async () => {
    const fetch = serve({ reasons });
    renderRows(fetch);
    const user = userEvent.setup();
    await chooseWay(user, 'Some rejected…');
    const dialog = await screen.findByRole('dialog', { name: 'Rejects on Mittens' });
    const bed = await within(dialog).findByRole('button', { name: 'Came off the bed' });
    const chewed = within(dialog).getByRole('button', { name: 'Chewed by a cat' });
    await user.click(bed);
    await user.click(chewed);
    expect(bed).toHaveAttribute('aria-pressed', 'false');
    await user.click(chewed);
    expect(chewed).toHaveAttribute('aria-pressed', 'false');
    await user.click(bed);
    await user.click(within(dialog).getByRole('button', { name: 'Enter later' }));
    await waitFor(() =>
      expect(cleared(fetch)).toEqual([
        {
          printers: [
            {
              id: MITTENS,
              runId: `run-of-${MITTENS}`,
              outcome: 'some_rejected',
              rejectReasonId: BED,
            },
          ],
        },
      ]),
    );
  });

  it('Some rejected opens the dialog with excluded clips filled in', async () => {
    const fetch = serve({
      runs: [run(MITTENS, { excludedParts: { [CLIP_A]: 1 } })],
    });
    renderRows(fetch);
    const user = userEvent.setup();
    await chooseWay(user, 'Some rejected');

    const dialog = await screen.findByRole('dialog', { name: 'Rejects on Mittens' });
    expect(within(dialog).getByText('Feather clip A')).toBeVisible();
    expect(
      within(dialog).getByText(
        'The printer skipped 1 during the print: the count cannot go below that.',
      ),
    ).toBeVisible();
    expect(within(dialog).getByRole('textbox', { name: 'Rejected Feather clip A' })).toHaveValue(
      '1',
    );
    expect(within(dialog).getByRole('textbox', { name: 'Rejected Feather clip B' })).toHaveValue(
      '0',
    );
    expect(within(dialog).getByText('11 of 12 are good, 1 rejected.')).toBeVisible();

    await user.click(
      within(dialog).getByRole('button', { name: 'One more rejected Feather clip B' }),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Cleared, 2 rejected' }));
    await waitFor(() =>
      expect(cleared(fetch)).toEqual([
        {
          printers: [
            {
              id: MITTENS,
              runId: `run-of-${MITTENS}`,
              outcome: 'rejects',
              rejects: { [CLIP_A]: 1, [CLIP_B]: 1 },
            },
          ],
        },
      ]),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a stepper stops at what the print made', async () => {
    renderRows(serve());
    const user = userEvent.setup();
    await chooseWay(user, 'Some rejected');
    const dialog = await screen.findByRole('dialog', { name: 'Rejects on Mittens' });
    const field = within(dialog).getByRole('textbox', { name: 'Rejected Feather clip A' });
    await user.clear(field);
    await user.type(field, '9');
    await user.tab();
    expect(field).toHaveValue('6');
  });

  it('a stepper cannot go below what the printer skipped', async () => {
    renderRows(serve({ runs: [run(MITTENS, { excludedParts: { [CLIP_A]: 2 } })] }));
    const user = userEvent.setup();
    await chooseWay(user, 'Some rejected');
    const dialog = await screen.findByRole('dialog', { name: 'Rejects on Mittens' });
    const field = within(dialog).getByRole('textbox', { name: 'Rejected Feather clip A' });
    expect(field).toHaveValue('2');
    expect(
      within(dialog).getByRole('button', { name: 'One fewer rejected Feather clip A' }),
    ).toBeDisabled();
    await user.clear(field);
    await user.type(field, '0');
    await user.tab();
    expect(field).toHaveValue('2');
  });

  it('a stepper stops at what the run lands for the part, not at what it printed', async () => {
    const lands = run(MITTENS);
    const first = lands.allocation[0];
    if (first === undefined) throw new Error('the fixture has lines');
    const fewer = { ...lands, allocation: [{ ...first, count: 4 }, ...lands.allocation.slice(1)] };
    renderRows(serve({ runs: [fewer] }));
    const user = userEvent.setup();
    await chooseWay(user, 'Some rejected');
    const dialog = await screen.findByRole('dialog', { name: 'Rejects on Mittens' });
    const field = within(dialog).getByRole('textbox', { name: 'Rejected Feather clip A' });
    expect(within(dialog).getAllByText('of 4')).toHaveLength(1);
    await user.clear(field);
    await user.type(field, '6');
    await user.tab();
    expect(field).toHaveValue('4');
  });

  it('the footnote links to the Needs details page and closes the dialog', async () => {
    renderRows(serve());
    const user = userEvent.setup();
    await chooseWay(user, 'Some rejected');
    const dialog = await screen.findByRole('dialog', { name: 'Rejects on Mittens' });
    const link = within(dialog).getByRole('link', { name: 'Needs details' });
    expect(link).toHaveAttribute('href', '/needs-details');
    await user.click(link);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('Enter later marks the run', async () => {
    const fetch = serve();
    renderRows(fetch);
    const user = userEvent.setup();
    await chooseWay(user, 'Some rejected');
    const dialog = await screen.findByRole('dialog', { name: 'Rejects on Mittens' });
    await user.click(within(dialog).getByRole('button', { name: 'Enter later' }));
    await waitFor(() =>
      expect(cleared(fetch)).toEqual([
        { printers: [{ id: MITTENS, runId: `run-of-${MITTENS}`, outcome: 'some_rejected' }] },
      ]),
    );
  });

  it('Cleared, repeat with too little filament opens the start dialog with the reason', async () => {
    const fetch = serve({
      clear: ({ printers }) => ({
        status: 200,
        body: {
          printers: [{ ...mittens, state: 'idle', waitingSince: null }],
          repeats: [
            {
              started: false,
              printerId: printers[0]?.id,
              reasons: ['may_run_short'],
              versionId: VERSION,
            },
          ],
        },
      }),
    });
    renderRows(fetch);
    await chooseWay(userEvent.setup(), 'Cleared, repeat');

    const dialog = await screen.findByRole('dialog', { name: 'Print Cat wand toy on Mittens' });
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'Mittens is cleared, but the print did not start again: the spool may run short.',
    );
    expect(fetch.calls).toContainEqual({
      method: 'GET',
      path: `/api/printers/${MITTENS}/start-preview`,
      body: undefined,
    });
    expect(cleared(fetch)).toEqual([
      { printers: [{ id: MITTENS, runId: `run-of-${MITTENS}`, outcome: 'repeat' }] },
    ]);
  });

  it('a repeat that one head stopped names the head', async () => {
    const fetch = serve({
      clear: () => ({
        status: 200,
        body: {
          printers: [{ ...mittens, state: 'idle', waitingSince: null }],
          repeats: [
            {
              started: false,
              printerId: MITTENS,
              reasons: ['print_blocked', 'not_on_list', 'no_filament'],
              tools: [
                { tool: 0, reasons: ['no_filament'] },
                { tool: 1, reasons: ['not_on_list'] },
              ],
              versionId: null,
            },
          ],
        },
      }),
    });
    renderRows(fetch);
    await chooseWay(userEvent.setup(), 'Cleared, repeat');
    expect(await screen.findByRole('dialog', { name: 'Repeat did not start' })).toHaveTextContent(
      'did not start again: a print block is in force, T0: no filament, T1: the plate’s filament profile is not on the printer’s list.',
    );
  });

  it('a repeat with no plate version says why and offers no start', async () => {
    const fetch = serve({
      clear: () => ({
        status: 200,
        body: {
          printers: [{ ...mittens, state: 'idle', waitingSince: null }],
          repeats: [
            { started: false, printerId: MITTENS, reasons: ['no_version'], versionId: null },
          ],
        },
      }),
    });
    renderRows(fetch);
    await chooseWay(userEvent.setup(), 'Cleared, repeat');
    const dialog = await screen.findByRole('dialog', { name: 'Repeat did not start' });
    expect(dialog).toHaveTextContent(
      'Mittens is cleared, but the print did not start again: the last print has no plate version to repeat.',
    );
    expect(within(dialog).queryByRole('button', { name: 'Start printing' })).toBeNull();
  });

  it('a repeat that started opens nothing', async () => {
    const fetch = serve({
      clear: () => ({
        status: 200,
        body: {
          printers: [{ ...mittens, state: 'printing', waitingSince: null }],
          repeats: [{ started: true, runId: 'new-run' }],
        },
      }),
    });
    renderRows(fetch);
    await chooseWay(userEvent.setup(), 'Cleared, repeat');
    await waitFor(() => expect(cleared(fetch)).toHaveLength(1));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('offers the repeat only to people who may start a print', async () => {
    renderRows(serve({ user: clearOnly }));
    const user = userEvent.setup();
    await user.click((await split()).more);
    expect(await screen.findByRole('menuitem', { name: /All rejected/ })).toBeVisible();
    expect(screen.queryByRole('menuitem', { name: /Cleared, repeat/ })).toBeNull();
  });

  it('hides the repeat when the farm starts the next plate itself, and keeps it while auto starts are off', async () => {
    const { unmount } = renderRows(serve({ autoStarts: 'on' }));
    const user = userEvent.setup();
    await user.click((await split()).more);
    expect(await screen.findByRole('menuitem', { name: /All rejected/ })).toBeVisible();
    await waitFor(() =>
      expect(screen.queryByRole('menuitem', { name: /Cleared, repeat/ })).toBeNull(),
    );
    unmount();
    renderRows(serve({ autoStarts: 'off' }));
    await user.click((await split()).more);
    expect(await screen.findByRole('menuitem', { name: /Cleared, repeat/ })).toBeVisible();
  });

  it('without prints.reject the menu offers only Some rejected, which asks for no numbers', async () => {
    const fetch = serve({ user: noNumbers });
    renderRows(fetch);
    const user = userEvent.setup();
    await user.click((await split()).more);
    expect(await screen.findByRole('menuitem', { name: /Some rejected/ })).toBeVisible();
    expect(screen.queryByRole('menuitem', { name: /All rejected/ })).toBeNull();
    await user.click(screen.getByRole('menuitem', { name: /Some rejected/ }));
    await waitFor(() =>
      expect(cleared(fetch)).toEqual([
        { printers: [{ id: MITTENS, runId: `run-of-${MITTENS}`, outcome: 'some_rejected' }] },
      ]),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('offers only repair after a cancelled print, and sends the printer to repair with the reasons', async () => {
    const fetch = serve({ runs: [run(MITTENS, { outcome: 'cancelled' })] });
    renderRows(fetch);
    await loaded();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'More ways to clear Mittens' }));
    const items = screen.getAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual([
      'Repair, all rejected…Mittens leaves work',
    ]);
    await user.click(items[0] as HTMLElement);
    const dialog = await screen.findByRole('dialog', { name: 'Mittens to repair' });
    await user.click(within(dialog).getByRole('checkbox', { name: 'Heating' }));
    await user.click(within(dialog).getByRole('button', { name: 'To repair' }));
    await waitFor(() =>
      expect(cleared(fetch)).toEqual([
        {
          printers: [
            {
              id: MITTENS,
              runId: `run-of-${MITTENS}`,
              outcome: 'repair_all_rejected',
              reasons: ['heating'],
            },
          ],
        },
      ]),
    );
  });

  it('with no run on the plate in the loaded list the request names none', async () => {
    const fetch = serve({ runs: [] });
    renderRows(fetch);
    await userEvent.setup().click(await loaded());
    await waitFor(() => expect(cleared(fetch)).toEqual([{ printers: [{ id: MITTENS }] }]));
  });

  it('keeps Cleared and All cleared disabled while the waiting runs are not known', async () => {
    const failing = fakeFetch((_method, path) => {
      if (path === '/api/auth/me') return { status: 200, body: operator };
      if (path === '/api/print-runs') return { status: 500, body: { error: 'Boom' } };
      return { status: 404, body: { error: 'Not found' } };
    });
    const { queryClient } = renderRows(failing, [mittens, whiskers]);
    const main = await screen.findByRole('button', { name: 'Mark Mittens as cleared' });
    const all = screen.getByRole('button', { name: 'All 2 cleared' });
    // The list failed for good (no retry in tests), not merely still loading.
    await waitFor(() =>
      expect(
        queryClient
          .getQueryCache()
          .findAll({ queryKey: PRINT_RUNS_KEY })
          .some((query) => query.state.status === 'error'),
      ).toBe(true),
    );
    expect(main).toBeDisabled();
    expect(all).toBeDisabled();
    expect(failing.calls.some((call) => call.path === '/api/printers/plate-cleared')).toBe(false);
  });

  it('keeps Cleared enabled when a later read of the waiting runs fails', async () => {
    const listFails = { on: false };
    const fetch = serve({ listFails });
    const { queryClient } = renderRows(fetch);
    const main = await loaded();
    listFails.on = true;
    await queryClient.invalidateQueries({ queryKey: PRINT_RUNS_KEY });
    // The failed refetch leaves the list it has, and the server checks the run a clear names.
    await waitFor(() =>
      expect(
        queryClient
          .getQueryCache()
          .findAll({ queryKey: PRINT_RUNS_KEY })
          .some((query) => query.state.status === 'error' && query.state.data !== undefined),
      ).toBe(true),
    );
    expect(main).toBeEnabled();
    await userEvent.setup().click(main);
    await waitFor(() =>
      expect(cleared(fetch)).toEqual([{ printers: [{ id: MITTENS, runId: `run-of-${MITTENS}` }] }]),
    );
  });

  it('All cleared sends each printer’s run', async () => {
    const fetch = serve({
      printers: [mittens, whiskers, luna],
      runs: [run(MITTENS, { excludedParts: { [CLIP_A]: 1 } }), run(WHISKERS), run(LUNA)],
    });
    renderRows(fetch, [mittens, whiskers, luna]);
    const user = userEvent.setup();
    await screen.findAllByRole('button', { name: /More ways to clear/ });
    await user.click(screen.getByRole('button', { name: 'All 3 cleared' }));

    const dialog = await screen.findByRole('dialog', { name: 'Mark 3 prints as cleared?' });
    expect(
      within(dialog).getByText('1 × Feather clip A rejected: skipped during the print'),
    ).toBeVisible();
    expect(within(dialog).getAllByText('every part is good')).toHaveLength(2);
    await user.click(within(dialog).getByRole('button', { name: 'All 3 cleared' }));
    await waitFor(() =>
      expect(cleared(fetch)).toEqual([
        {
          printers: [
            { id: MITTENS, runId: `run-of-${MITTENS}` },
            { id: WHISKERS, runId: `run-of-${WHISKERS}` },
            { id: LUNA, runId: `run-of-${LUNA}` },
          ],
        },
      ]),
    );
  });

  it('All cleared says a cancelled or failed print lands nothing, not that every part is good', async () => {
    const fetch = serve({
      printers: [mittens, whiskers, luna],
      runs: [
        run(MITTENS, { outcome: 'cancelled' }),
        run(WHISKERS, { outcome: 'error' }),
        run(LUNA),
      ],
    });
    renderRows(fetch, [mittens, whiskers, luna]);
    const user = userEvent.setup();
    await screen.findAllByRole('button', { name: /More ways to clear/ });
    await user.click(screen.getByRole('button', { name: 'All 3 cleared' }));

    const dialog = await screen.findByRole('dialog', { name: 'Mark 3 prints as cleared?' });
    expect(within(dialog).getAllByText('nothing lands: the print did not finish')).toHaveLength(2);
    expect(within(dialog).getAllByText('every part is good')).toHaveLength(1);
  });

  it('a stale clear shows the refusal and keeps the dialog', async () => {
    const fetch = serve({
      clear: () => ({
        status: 409,
        body: { error: 'The plate changed', code: 'stale_clear' },
      }),
    });
    renderRows(fetch);
    const user = userEvent.setup();
    await chooseWay(user, 'Some rejected');
    const dialog = await screen.findByRole('dialog', { name: 'Rejects on Mittens' });
    await user.click(
      within(dialog).getByRole('button', { name: 'One more rejected Feather clip A' }),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Cleared, 1 rejected' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Mittens was already cleared by someone else, so nothing changed.',
    );
    expect(dialog).toBeVisible();
    expect(within(dialog).getByRole('textbox', { name: 'Rejected Feather clip A' })).toHaveValue(
      '1',
    );
    // The runs are read again, so a retry names what waits now.
    await waitFor(() =>
      expect(fetch.calls.filter((c) => c.path === '/api/print-runs').length).toBeGreaterThan(1),
    );
  });

  it('a printer tile stays one link to its printer', async () => {
    renderInApp(<PrinterTile printer={mittens} now={TEST_NOW} />, {
      clock,
      fetch: serve(),
    });
    const link = await screen.findByRole('link', { name: 'Mittens' });
    expect(link).toHaveAttribute('href', `/printers/${MITTENS}`);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
