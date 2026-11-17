import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import { fakeFetch, me, printer } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { DecisionPanel } from './DecisionPanel.tsx';
import type { Candidate, Decision, StartDecision } from './queries.ts';

const clock = new FakeClock(new Date('2026-10-26T23:43:00Z'));

const LUNA = '00000000-0000-4000-8000-000000000021';
const MICE = '00000000-0000-4000-8000-0000000000e1';
const WANDS = '00000000-0000-4000-8000-0000000000e2';
const MICE_PLATE = '00000000-0000-4000-8000-0000000000f1';
const WANDS_PLATE = '00000000-0000-4000-8000-0000000000f2';
const POST_PLATE = '00000000-0000-4000-8000-0000000000f3';

const luna = printer({ id: LUNA, name: 'Luna' });

const orders = [
  { id: MICE, name: 'Laser mice' },
  { id: WANDS, name: 'Cat wands' },
];

function candidate(overrides: Partial<Candidate> = {}): Candidate {
  return {
    plateId: MICE_PLATE,
    plateName: 'Laser mouse shells',
    versionId: 'version-mice',
    orderId: MICE,
    allocation: [{ orderId: MICE, parts: {} }],
    queuePriority: 2,
    orderPriority: 1,
    deadlineAtRisk: false,
    hassle: 'normal',
    heatAt: '2026-10-26T23:45:00.000Z',
    printAt: '2026-10-26T23:50:00.000Z',
    endsAt: '2026-10-27T03:25:00.000Z',
    clearAt: '2026-10-27T08:00:00.000Z',
    idleS: 4 * 3600 + 35 * 60,
    runoutAt: null,
    spoolFirst: false,
    confirmationReasons: [],
    grams: 140,
    thumbnailUrl: '/api/plate-versions/version-mice/files/thumbnail',
    ...overrides,
  } as Candidate;
}

const wands = candidate({
  plateId: WANDS_PLATE,
  plateName: 'Cat wand handles',
  versionId: 'version-wands',
  orderId: WANDS,
  allocation: [{ orderId: WANDS, parts: {} }],
  queuePriority: 1,
  orderPriority: 1,
  deadlineAtRisk: true,
  endsAt: '2026-10-27T01:00:00.000Z',
  idleS: 7 * 3600,
  thumbnailUrl: null,
});

function start(overrides: Partial<StartDecision> = {}): StartDecision {
  return {
    plate: candidate(),
    rule: 'idle_swap',
    awaitsConfirmation: false,
    confirmationReasons: [],
    confirmation: null,
    frozen: false,
    replaces: null,
    powerWaitS: 0,
    thresholdS: 3600,
    followUp: {
      plateId: WANDS_PLATE,
      plateName: 'Cat wand handles',
      orderId: WANDS,
      heatAt: '2026-10-27T08:00:00.000Z',
      endsAt: '2026-10-27T11:10:00.000Z',
      clearAt: '2026-10-27T12:00:00.000Z',
      idleS: 50 * 60,
    },
    passedOver: [{ plate: wands, reason: 'swapped_out', savedS: 2 * 3600 + 30 * 60 }],
    stretch: null,
    skipped: [],
    measurementFirst: null,
    unmappedSlots: [],
    loadedSpool: null,
    ...overrides,
  } as StartDecision;
}

function decision(overrides: Partial<Decision> = {}): Decision {
  return {
    printerId: LUNA,
    likely: false,
    mode: 'on',
    kind: 'start',
    start: start(),
    wait: null,
    measure: null,
    explanation: [],
    ...overrides,
  } as Decision;
}

const OPERATOR = me({ permissions: [...me().permissions, 'prints.start'] });

function serve(
  answer: Decision | null,
  options: { user?: Me; mode?: 'off' | 'shadow' | 'on'; nextPlate?: { status: number } } = {},
) {
  return fakeFetch((method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: options.user ?? OPERATOR };
    if (path === '/api/printers') return { status: 200, body: [luna] };
    if (path === '/api/orders') return { status: 200, body: orders };
    if (path === '/api/named-colours') return { status: 200, body: [] };
    if (path === '/api/scheduler/decisions') {
      return {
        status: 200,
        body: { mode: options.mode ?? answer?.mode ?? 'on', decisions: answer ? [answer] : [] },
      };
    }
    if (method === 'PUT' && path === `/api/printers/${LUNA}/next-plate`) {
      const status = options.nextPlate?.status ?? 200;
      return status === 200
        ? { status, body: { decision: answer } }
        : {
            status,
            body: { error: 'The printer cannot take this plate now', code: 'plate_not_possible' },
          };
    }
    if (method === 'PUT' && path === `/api/printers/${LUNA}/mode`) {
      return { status: 200, body: { ...luna, mode: 'manual' } };
    }
    if (method === 'POST' && path === `/api/printers/${LUNA}/start-confirmation`) {
      return { status: 200, body: { decision: answer, linked: [] } };
    }
    return { status: 404, body: { error: 'not here' } };
  });
}

function open(
  answer: Decision | null,
  options: Parameters<typeof serve>[1] & { onStartByHand?: () => void } = {},
) {
  const fetch = serve(answer, options);
  renderInApp(
    <DecisionPanel
      printer={luna}
      onAnother={() => {}}
      onStartByHand={options.onStartByHand ?? (() => {})}
    />,
    { clock, fetch },
  );
  return fetch;
}

/** The rows of the compared plates, without the header row. */
function rowsOf(panel: HTMLElement): HTMLElement[] {
  return within(within(panel).getByRole('table')).getAllByRole('row').slice(1);
}

describe('the decision panel', () => {
  afterEach(() => activateLocale('en'));

  it('renders a start in Ukrainian: plate, orders, the four facts and the compared plates', async () => {
    activateLocale('uk');
    open(decision());
    const panel = await screen.findByRole('region', { name: 'Наступна плита' });
    expect(panel).toHaveTextContent('Laser mouse shells');
    // The order names arrive after the decision.
    await waitFor(() => expect(panel).toHaveTextContent('Laser mice, пріоритет 2.1'));
    expect(panel).toHaveTextContent('Нагрів23:45');
    expect(panel).toHaveTextContent('Кінець03:25');
    expect(panel).toHaveTextContent('Знімуть08:00');
    expect(panel).toHaveTextContent('Простій4 год 35 хв');
    expect(panel).toHaveTextContent('Далі, ймовірно, Cat wand handles до 11:10, простій 50 хв');
    expect(
      await within(panel).findByText('Замовлення «Cat wands» не встигає до дедлайну'),
    ).toBeInTheDocument();
    const table = within(panel).getByRole('table');
    expect(
      within(table).getByRole('columnheader', { name: 'Обрана заощаджує' }),
    ).toBeInTheDocument();
    const rows = rowsOf(panel);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toHaveTextContent('Cat wands, пріоритет 1.1, не встигає до дедлайну');
    expect(rows[1]).toHaveTextContent('2 год 30 хв');
    expect(panel).toHaveTextContent('Нижчий пріоритет іде першим');
  });

  it('hides the table when the chosen plate is the only one and nothing was left out', async () => {
    open(decision({ start: start({ rule: 'only_option', passedOver: [] }) }));
    const panel = await screen.findByRole('region', { name: 'Next plate' });
    expect(within(panel).queryByRole('table')).toBeNull();
    expect(panel).toHaveTextContent('The only plate that fits.');
  });

  it('a plate the farm plan chose says what the plan gains', async () => {
    open(
      decision({
        start: start({
          rule: 'farm_plan',
          farmPlan: {
            plateId: WANDS_PLATE,
            plateName: 'Cat wand handles',
            visits: 1,
            visitsBefore: 3,
            savedS: 90 * 60,
            until: '2026-10-27T16:50:00.000Z',
          },
          passedOver: [],
        }),
      }),
    );
    const panel = await screen.findByRole('region', { name: 'Next plate' });
    expect(panel).toHaveTextContent(
      /Chosen for the farm as a whole instead of Cat wand handles: 1 visit until .*16:50 instead of 3\./,
    );
  });

  it('a wait shows its one reason', async () => {
    open(
      decision({
        kind: 'wait',
        start: null,
        wait: { reason: 'no_matching_colour', text: null, stretch: null },
      }),
    );
    const panel = await screen.findByRole('region', { name: 'Next plate' });
    expect(panel).toHaveTextContent('Waits: no loaded filament matches the orders’ colours');
  });

  it('shows nothing while the scheduler is off', async () => {
    const fetch = open(null, { mode: 'off' });
    await waitFor(() =>
      expect(fetch.calls.some((call) => call.path === '/api/scheduler/decisions')).toBe(true),
    );
    expect(screen.queryByRole('region', { name: 'Next plate' })).toBeNull();
  });

  it('in mode on, the chosen row starts by itself and Print on another sends it as the next plate', async () => {
    const user = userEvent.setup();
    const fetch = open(decision());
    const panel = await screen.findByRole('region', { name: 'Next plate' });
    const [chosen, other] = rowsOf(panel) as [HTMLElement, HTMLElement];
    expect(chosen).toHaveTextContent('starts by itself');
    expect(within(chosen).queryByRole('button')).toBeNull();
    await user.click(within(other).getByRole('button', { name: 'Print Cat wand handles' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: `/api/printers/${LUNA}/next-plate`,
        body: { plateId: WANDS_PLATE },
      }),
    );
  });

  it('says why the scheduler refused the plate', async () => {
    const user = userEvent.setup();
    open(decision(), { nextPlate: { status: 409 } });
    await user.click(await screen.findByRole('button', { name: 'Print Cat wand handles' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This printer cannot take that plate now.',
    );
  });

  it('in shadow mode every row prints by hand, brass on the chosen one', async () => {
    const user = userEvent.setup();
    const onStartByHand = vi.fn();
    open(decision({ mode: 'shadow' }), { mode: 'shadow', onStartByHand });
    const panel = await screen.findByRole('region', { name: 'Next plate' });
    expect(panel).toHaveTextContent('Shadow mode: starts nothing');
    expect(within(panel).queryByRole('button', { name: 'Do not print' })).toBeNull();
    const chosen = within(panel).getByRole('button', { name: 'Print Laser mouse shells' });
    const other = within(panel).getByRole('button', { name: 'Print Cat wand handles' });
    expect(chosen.className).toContain('from-brass-hi');
    expect(other.className).not.toContain('from-brass-hi');
    await user.click(chosen);
    expect(onStartByHand).toHaveBeenCalledWith({ versionId: 'version-mice', orderId: MICE });
  });

  it('a likely decision says so, and its other rows schedule the next plate', async () => {
    const user = userEvent.setup();
    const fetch = open(decision({ likely: true }));
    const panel = await screen.findByRole('region', { name: 'Next plate, likely' });
    expect(panel).toHaveTextContent(
      'The scheduler decides when the current plate is cleared; until then the choice can change.',
    );
    const [chosen, other] = rowsOf(panel) as [HTMLElement, HTMLElement];
    expect(chosen).toHaveTextContent('goes next');
    expect(within(chosen).queryByRole('button')).toBeNull();
    expect(within(other).queryByRole('button', { name: 'Print Cat wand handles' })).toBeNull();
    await user.click(within(other).getByRole('button', { name: 'Schedule Cat wand handles' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: `/api/printers/${LUNA}/next-plate`,
        body: { plateId: WANDS_PLATE },
      }),
    );
    expect(within(panel).getByRole('button', { name: 'Plan nothing' })).toBeInTheDocument();
  });

  it('a likely decision in shadow mode has no buttons on its rows', async () => {
    open(decision({ likely: true, mode: 'shadow' }), { mode: 'shadow' });
    const panel = await screen.findByRole('region', { name: 'Next plate, likely' });
    expect(within(within(panel).getByRole('table')).queryByRole('button')).toBeNull();
  });

  it('shows plates left out for a print block as grey rows with the block and no button', async () => {
    open(
      decision({
        start: start({
          passedOver: [],
          stretch: {
            from: '2026-10-27T01:00:00.000Z',
            to: '2026-10-27T07:00:00.000Z',
            blockIds: ['block-1'],
            notes: ['Night'],
          },
          skipped: [
            {
              plateId: POST_PLATE,
              plateName: 'Scratching post base',
              endsAt: '2026-10-27T05:00:00.000Z',
            },
          ],
        }),
      }),
    );
    const panel = await screen.findByRole('region', { name: 'Next plate' });
    const rows = rowsOf(panel);
    expect(rows).toHaveLength(2);
    const left = rows[1] as HTMLElement;
    expect(left).toHaveTextContent('Scratching post base');
    expect(left).toHaveTextContent('05:00');
    expect(left).toHaveTextContent('print block 01:00–07:00 (Night)');
    expect(left).toHaveClass('text-muted');
    expect(within(left).queryByRole('button')).toBeNull();
  });

  it('a frozen reservation names the better plate and highlights its row', async () => {
    open(
      decision({
        start: start({
          rule: 'frozen',
          frozen: true,
          confirmation: { confirmedAt: '2026-10-26T23:02:00.000Z', confirmedBy: 'tabby' },
          passedOver: [{ plate: wands, reason: 'lower_priority', savedS: -(1 * 3600 + 30 * 60) }],
        }),
      }),
    );
    const panel = await screen.findByRole('region', { name: 'Next plate' });
    const hint = within(panel).getByRole('status');
    expect(hint).toHaveTextContent('A better plate turned up: Cat wand handles');
    expect(within(hint).getByText('stands idle 1 h 30 min less').tagName).toBe('STRONG');
    const [confirmed, better] = rowsOf(panel) as [HTMLElement, HTMLElement];
    expect(confirmed).toHaveTextContent('confirmed at 23:02, tabby');
    expect(better).toHaveClass('bg-brass-tint');
    expect(better).toHaveTextContent('Better');
    expect(better).toHaveTextContent('−1 h 30 min');
    expect(
      within(better).getByRole('button', { name: 'Print Cat wand handles' }).className,
    ).toContain('from-brass-hi');
  });

  it('a replaced reservation says which plate it was', async () => {
    open(decision({ start: start({ replaces: { plateId: WANDS_PLATE, orderId: WANDS } }) }));
    const panel = await screen.findByRole('region', { name: 'Next plate' });
    expect(panel).toHaveTextContent('Plate replaced: it was Cat wand handles');
  });

  it('Do not print switches the printer to manual', async () => {
    const user = userEvent.setup();
    const fetch = open(decision());
    await user.click(await screen.findByRole('button', { name: 'Do not print' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: `/api/printers/${LUNA}/mode`,
        body: { mode: 'manual' },
      }),
    );
  });

  it('without printers.operate there is no confirm, no row buttons and no Do not print', async () => {
    const viewer = me({ roles: ['viewer'], permissions: ['printers.view', 'orders.view'] });
    open(
      decision({
        start: start({ awaitsConfirmation: true, confirmationReasons: ['pause_change'] }),
      }),
      { user: viewer },
    );
    const panel = await screen.findByRole('region', { name: 'Next plate' });
    expect(panel).toHaveTextContent('Waits for a start confirmation');
    expect(within(panel).queryByRole('button')).toBeNull();
  });

  it('confirms a start that waits for a person, with the loaded spool and the grams', async () => {
    const user = userEvent.setup();
    const fetch = open(
      decision({
        start: start({
          awaitsConfirmation: true,
          confirmationReasons: ['pause_change'],
          loadedSpool: {
            spoolId: '7',
            filamentId: '3',
            material: 'PLA',
            colour: 'ff8800',
            colourName: null,
          },
        }),
      }),
    );
    await user.click(await screen.findByRole('button', { name: 'Confirm start' }));
    const dialog = await screen.findByRole('dialog', { name: 'Confirm the start on Luna' });
    expect(dialog).toHaveTextContent('Laser mouse shells');
    expect(dialog).toHaveTextContent('PLA');
    expect(dialog).toHaveTextContent('the plate takes 140 g');
    expect(dialog).toHaveTextContent('The plate has a filament change at a pause');
    expect(dialog).toHaveTextContent('The bed heats as soon as you confirm.');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm start' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: `/api/printers/${LUNA}/start-confirmation`,
        body: {},
      }),
    );
  });

  it('names an order without its name when the person may not see orders', async () => {
    const blind = me({ permissions: ['printers.view', 'printers.operate'] });
    const fetch = open(decision({ start: start({ passedOver: [] }) }), { user: blind });
    const panel = await screen.findByRole('region', { name: 'Next plate' });
    expect(panel).toHaveTextContent('An order, priority 2.1');
    expect(fetch.calls.some((call) => call.path === '/api/orders')).toBe(false);
  });
});
