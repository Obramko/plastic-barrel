import { DEFAULT_SETTINGS, FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { Me, Place, PrinterView, Visit, VisitPlan, VisitResponse } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import {
  cell,
  FARM_LOCATION,
  fakeFetch,
  me,
  place,
  pressWhenEnabled,
  printer,
  printing,
  schedulerDecision,
  schedulerStart,
  TEST_NOW,
  visitPlan,
  visitResponse,
} from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import type { Decision, SchedulerModeState, WaitingPlate } from '../scheduler/queries.ts';
import { FarmOverview } from './FarmOverview.tsx';

const clock = new FakeClock(TEST_NOW);
const MIN = 60_000;

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

/** Makes the app see a phone: narrower than the `desk` breakpoint. */
function stubPhone() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
}

function ago(minutes: number): string {
  return new Date(TEST_NOW.getTime() - minutes * MIN).toISOString();
}

function at(minutes: number): string {
  return new Date(TEST_NOW.getTime() + minutes * MIN).toISOString();
}

const SUNNY_ID = '00000000-0000-4000-8000-0000000000c2';
const DOOR_ID = '00000000-0000-4000-8000-0000000000c3';
const SHELF_ID = '00000000-0000-4000-8000-0000000000c4';

const tower = place();
const sunnyTable = place({ id: SUNNY_ID, name: 'Sunny table', kind: 'table', rows: 2, columns: 2 });
const byTheDoor = place({ id: DOOR_ID, name: 'By the door', kind: 'floor', rows: 1, columns: 1 });
const lowShelf = place({ id: SHELF_ID, name: 'Low shelf', kind: 'rack', rows: 1, columns: 3 });

function on(target: Place, row: number, column: number): PrinterView['place'] {
  return { id: target.id, name: target.name, row, column };
}

const luna = printer({
  id: '00000000-0000-4000-8000-000000000011',
  name: 'Luna',
  place: cell(1, 1),
  needsCheck: { reason: 'print_cancelled' },
  waitingSince: ago(12),
});
const oreo = printer({
  id: '00000000-0000-4000-8000-000000000012',
  name: 'Oreo',
  place: null,
  needsCheck: { reason: 'first_connection' },
  waitingSince: ago(3),
});
const felix = printer({
  id: '00000000-0000-4000-8000-000000000013',
  name: 'Felix',
  place: on(sunnyTable, 0, 1),
  state: 'awaiting_clear',
  waitingSince: ago(30),
});
const patches = printing({
  id: '00000000-0000-4000-8000-000000000014',
  name: 'Patches',
  place: cell(0, 0),
});
/** Ran 20 minutes past its slicer estimate: progress 100 %, nothing left, still printing. */
const whiskers = (() => {
  const base = printing(
    { id: '00000000-0000-4000-8000-000000000015', name: 'Whiskers', place: on(byTheDoor, 0, 0) },
    0,
  );
  return {
    ...base,
    snapshot: {
      ...base.snapshot,
      job: { ...base.snapshot.job, progress: 1, printDurationS: 4800, estimatedTotalS: 3600 },
    },
  };
})();

/** Paused at 64 % with its filament sensor on and empty: it needs a spool. */
const biscuit = (() => {
  const base = printer({
    id: '00000000-0000-4000-8000-000000000018',
    name: 'Biscuit',
    place: on(sunnyTable, 1, 0),
    state: 'paused',
    waitingSince: ago(8),
  });
  return {
    ...base,
    snapshot: {
      ...base.snapshot,
      job: { ...base.snapshot.job, state: 'paused', progress: 0.64 },
      filamentSensors: [
        { name: 'runout', kind: 'switch' as const, enabled: true, filamentDetected: false },
      ],
    },
  };
})();
/** Paused at 23 % for another reason: its filament is there. */
const tabby = (() => {
  const base = printer({
    id: '00000000-0000-4000-8000-000000000019',
    name: 'Tabby',
    place: cell(2, 1),
    state: 'paused',
    waitingSince: ago(6),
  });
  return {
    ...base,
    snapshot: {
      ...base.snapshot,
      job: { ...base.snapshot.job, state: 'paused', progress: 0.23 },
      filamentSensors: [
        { name: 'runout', kind: 'switch' as const, enabled: true, filamentDetected: true },
      ],
    },
  };
})();

/** An element's accessible name, from the element its `aria-labelledby` points at. */
function accessibleName(element: HTMLElement): string {
  const id = element.getAttribute('aria-labelledby');
  return (id === null ? null : document.getElementById(id)?.textContent) ?? '';
}

const operator = me();
const viewer = me({ roles: ['viewer'], permissions: ['printers.view'] });
const manager = me({
  roles: ['admin'],
  permissions: ['printers.view', 'printers.operate', 'printers.manage'],
});

function serve(
  user: Me,
  printers: PrinterView[],
  options: {
    places?: Place[];
    visit?: VisitPlan;
    /** The whole answer of `GET /api/visit`, for a farm of several locations. */
    visits?: VisitResponse | undefined;
    clearFails?: boolean;
    /** What applies to the user; the server answers no settings without it. */
    settings?: Record<string, unknown>;
    /** The answer of `GET /api/presence`; the server answers an empty list without it. */
    presence?: unknown[];
    /** The answer of `GET /api/presence/breaks`; the server answers an empty list without it. */
    breaks?: unknown[];
    /** The scheduler's decisions in the mode `on`; 404 without them. */
    decisions?: Decision[];
    /** The newest entry of the decision log, by printer. */
    /** The scheduler's mode and who set it; 404 without it. */
    mode?: SchedulerModeState;
    /** What the scheduler would start on each printer, by printer id. */
    nextRows?: Record<string, Decision>;
    /** The answer of `GET /api/scheduler/next`; 404 without it. */
    next?: Decision[];
    /** The answer of `GET /api/scheduler/waiting-plates`; 404 without it. */
    waitingPlates?: WaitingPlate[];
    /** The answer of `GET /api/schedulers`; 404 without it. */
    schedulers?: unknown[];
  } = {},
) {
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/schedulers' && options.schedulers !== undefined) {
      return { status: 200, body: { schedulers: options.schedulers } };
    }
    if (path === '/api/settings' && options.settings !== undefined) {
      const effective = { ...DEFAULT_SETTINGS, ...options.settings };
      return { status: 200, body: { farm: DEFAULT_SETTINGS, mine: {}, effective } };
    }
    if (path === '/api/printers' && method === 'GET') return { status: 200, body: printers };
    if (path === '/api/presence') return { status: 200, body: options.presence ?? [] };
    if (path === '/api/presence/breaks') return { status: 200, body: options.breaks ?? [] };
    if (path === '/api/scheduler/decisions' && options.decisions !== undefined) {
      return { status: 200, body: { mode: 'on', at: null, decisions: options.decisions } };
    }
    if (path === '/api/scheduler/mode' && options.mode !== undefined) {
      if (method === 'PUT') {
        const mode = (body as { mode: 'off' | 'on' }).mode;
        return {
          status: 200,
          body: { mode, changedAt: TEST_NOW.toISOString(), changedBy: 'tabby' },
        };
      }
      return { status: 200, body: options.mode };
    }
    if (path === '/api/scheduler/waiting-plates' && options.waitingPlates !== undefined) {
      return { status: 200, body: { plates: options.waitingPlates } };
    }
    if (path === '/api/scheduler/next' && options.next !== undefined) {
      return { status: 200, body: { decisions: options.next } };
    }
    const nextRow = /^\/api\/printers\/([^/]+)\/next-row$/.exec(path);
    if (nextRow !== null && options.nextRows !== undefined) {
      return {
        status: 200,
        body: { decision: options.nextRows[nextRow[1] as string] ?? null, presenceEnd: null },
      };
    }
    if (path === '/api/visit')
      return { status: 200, body: options.visits ?? visitResponse(options.visit) };
    if (path === '/api/places') {
      return { status: 200, body: options.places ?? [tower, sunnyTable, byTheDoor] };
    }
    if (path === '/api/printers/needs-check/clear') {
      if (options.clearFails === true) return { status: 500, body: { error: 'Boom' } };
      const ids = (body as { ids: string[] }).ids;
      return {
        status: 200,
        body: printers
          .filter((p) => ids.includes(p.id))
          .map((p) => ({ ...p, needsCheck: null, waitingSince: null })),
      };
    }
    if (path === '/api/printers/plate-cleared') {
      if (options.clearFails === true) return { status: 409, body: { error: 'Boom' } };
      const ids = (body as { printers: Array<{ id: string }> }).printers.map(({ id }) => id);
      return {
        status: 200,
        body: {
          printers: printers
            .filter((p) => ids.includes(p.id))
            .map((p) => ({ ...p, state: 'idle', waitingSince: null })),
          repeats: [],
        },
      };
    }
    // The runs the plates wait on: none, so a clear names no run.
    if (path === '/api/print-runs') return { status: 200, body: [] };
    return { status: 404, body: { error: 'Not found' } };
  });
}

function openFarm(fetch: typeof globalThis.fetch, path = '/') {
  return render(
    <App fetch={fetch} clock={clock} history={createMemoryHistory({ initialEntries: [path] })} />,
  );
}

async function needsYou() {
  return screen.findByRole('region', { name: /Needs you|Потребують вас/ });
}

async function visitHeader() {
  return screen.findByRole('region', { name: /Next visit|Наступний обхід/ });
}

describe('farm page: the scheduler switch (scheduler switch spec 5.1, 5.5)', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const off = { mode: 'off' as const, changedAt: null, changedBy: null };

  it('shows someone without scheduler.mode nothing while the scheduler is off', async () => {
    openFarm(serve(viewer, [], { mode: off }));
    await screen.findByRole('heading', { name: 'Farm', level: 1 });
    await screen.findByText('No printers yet');
    expect(screen.queryByText(/Scheduler/)).not.toBeInTheDocument();
  });

  it('shows someone without scheduler.mode that auto starts are on, as a line', async () => {
    const on = { mode: 'on' as const, changedAt: TEST_NOW.toISOString(), changedBy: 'tabby' };
    openFarm(serve(viewer, [], { mode: on }));
    expect(await screen.findByText('Auto starts: on')).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });

  it('says which printers wait for an outside scheduler that does not answer (rethink spec 11.6d)', async () => {
    const tom = printer({ id: '00000000-0000-4000-8000-0000000000a1', name: 'Tom', mode: 'auto' });
    const on = { mode: 'on' as const, changedAt: TEST_NOW.toISOString(), changedBy: 'tabby' };
    const switcher = me({
      permissions: [...operator.permissions, 'scheduler.mode', 'queues.view'],
    });
    openFarm(
      serve(switcher, [tom], {
        mode: on,
        schedulers: [
          {
            id: 'longest-plate-first',
            name: 'Longest plate first',
            builtIn: false,
            imagines: true,
            lastSeenAt: null,
            waitingSince: TEST_NOW.toISOString(),
            waitingPrinterIds: [tom.id],
          },
        ],
      }),
    );
    const waiting = await screen.findByText(/Longest plate first has not answered for Tom since/);
    expect(waiting).toHaveTextContent(
      'They wait until it answers or their queues get another scheduler.',
    );
  });

  it('asks before turning auto starts on and names what starts at once (owner, 24 November)', async () => {
    const tom = printer({ id: '00000000-0000-4000-8000-0000000000a1', name: 'Tom', mode: 'auto' });
    const mittens = printer({
      id: '00000000-0000-4000-8000-0000000000a2',
      name: 'Mittens',
      mode: 'manual',
    });
    const switcher = me({
      permissions: [...operator.permissions, 'scheduler.mode', 'prints.start'],
    });
    const fetch = serve(switcher, [tom, mittens], {
      mode: off,
      nextRows: { [tom.id]: schedulerDecision({ printerId: tom.id, outcome: 'suggested' }) },
    });
    openFarm(fetch);
    const user = userEvent.setup();
    const modes = await screen.findByRole('radiogroup', { name: 'Auto starts' });
    expect(within(modes).getByRole('radio', { name: 'Off' })).toBeChecked();
    await user.click(within(modes).getByRole('radio', { name: 'On' }));
    const dialog = await screen.findByRole('dialog', { name: 'Turn auto starts on?' });
    expect(await within(dialog).findByText('Tom: Laser mouse shells from Day')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('In manual, nothing starts by itself: Mittens.');
    await user.click(within(dialog).getByRole('button', { name: 'Turn on' }));
    await waitFor(() =>
      expect(
        fetch.calls.some((call) => call.method === 'PUT' && call.path === '/api/scheduler/mode'),
      ).toBe(true),
    );
  });
});

describe('farm page: when to go to the printers (spec 2.1.8)', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('says Go now when a person can go, naming the waiting printers', async () => {
    openFarm(
      serve(operator, [luna, felix], {
        visit: visitPlan({
          next: {
            canGoAt: at(0),
            shouldGoAt: at(30),
            printers: [
              { id: felix.id, name: 'Felix', action: 'clear', readyAt: ago(30) },
              { id: luna.id, name: 'Luna', action: 'clear', readyAt: ago(12) },
            ],
          },
        }),
      }),
    );
    const header = await visitHeader();
    await waitFor(() => expect(header).toHaveTextContent('Go now'));
    expect(within(header).getByRole('link', { name: 'Felix' })).toHaveAttribute(
      'href',
      `/printers/${felix.id}`,
    );
    expect(within(header).getByRole('link', { name: 'Luna' })).toHaveAttribute(
      'href',
      `/printers/${luna.id}`,
    );
    expect(header).not.toHaveTextContent(/in \d+ min/);
  });

  it('counts a visit due within a minute as now', async () => {
    openFarm(
      serve(operator, [patches], {
        visit: visitPlan({
          next: {
            canGoAt: new Date(TEST_NOW.getTime() + 30_000).toISOString(),
            shouldGoAt: at(30),
            printers: [{ id: patches.id, name: 'Patches', action: 'clear', readyAt: at(0) }],
          },
        }),
      }),
    );
    await waitFor(async () => expect(await visitHeader()).toHaveTextContent('Go now'));
  });

  it('gives a later visit as a large clock time and how long until it', async () => {
    openFarm(
      serve(operator, [patches], {
        visit: visitPlan({
          next: {
            canGoAt: at(25),
            shouldGoAt: at(25),
            printers: [{ id: patches.id, name: 'Patches', action: 'clear', readyAt: at(25) }],
          },
        }),
      }),
    );
    const header = await visitHeader();
    await waitFor(() => expect(header).toHaveTextContent('00:08'));
    expect(header).toHaveTextContent('in 25 min');
    expect(header).not.toHaveTextContent('Go now');
    expect(header).not.toHaveTextContent('remind');
    expect(within(header).getAllByText('00:08')[0]).toHaveClass('mono', 'text-clock');
    expect(within(header).getByRole('link', { name: 'Patches' })).toHaveAttribute(
      'href',
      `/printers/${patches.id}`,
    );
  });

  it.each([
    [1, 'за 1 хвилину'],
    [2, 'за 2 хвилини'],
    [5, 'за 5 хвилин'],
    [21, 'за 21 хвилину'],
  ])('says how long until a visit %i min away with the Ukrainian plural', async (minutes, text) => {
    activateLocale('uk');
    renderInApp(<FarmOverview />, {
      clock,
      fetch: serve(operator, [patches], {
        visit: visitPlan({
          next: {
            canGoAt: at(minutes),
            shouldGoAt: at(minutes),
            printers: [{ id: patches.id, name: 'Patches', action: 'clear', readyAt: at(minutes) }],
          },
        }),
      }),
    });
    await waitFor(async () => expect(await visitHeader()).toHaveTextContent(text));
  });

  it('says Go now in Ukrainian', async () => {
    activateLocale('uk');
    renderInApp(<FarmOverview />, {
      clock,
      fetch: serve(operator, [felix], {
        visit: visitPlan({
          next: {
            canGoAt: at(0),
            shouldGoAt: at(30),
            printers: [{ id: felix.id, name: 'Felix', action: 'clear', readyAt: ago(30) }],
          },
        }),
      }),
    });
    await waitFor(async () => expect(await visitHeader()).toHaveTextContent('Йти зараз'));
  });

  it('says when it will call you when that is later than you can go', async () => {
    openFarm(
      serve(operator, [patches], {
        visit: visitPlan({
          intervalMin: 15,
          next: {
            canGoAt: at(9),
            shouldGoAt: at(20),
            printers: [{ id: patches.id, name: 'Patches', action: 'clear', readyAt: at(9) }],
          },
        }),
      }),
    );
    const header = await visitHeader();
    await waitFor(() => expect(header).toHaveTextContent('23:52'));
    expect(within(header).getAllByText('23:52')[0]).toHaveClass('text-clock');
    expect(within(header).getByText(/remind/)).toHaveTextContent('I’ll remind you at 00:03');
    expect(within(header).getByText(/remind/)).toHaveClass('text-meta');
  });

  it('says when it will call you in Ukrainian', async () => {
    activateLocale('uk');
    renderInApp(<FarmOverview />, {
      clock,
      fetch: serve(operator, [patches], {
        visit: visitPlan({
          next: {
            canGoAt: at(9),
            shouldGoAt: at(20),
            printers: [{ id: patches.id, name: 'Patches', action: 'clear', readyAt: at(9) }],
          },
        }),
      }),
    });
    await waitFor(async () => expect(await visitHeader()).toHaveTextContent('Нагадаю о 00:03'));
  });

  it('says Time to go once the should-go time has passed, still naming the printers', async () => {
    openFarm(
      serve(operator, [luna, felix], {
        visit: visitPlan({
          next: {
            canGoAt: at(0),
            shouldGoAt: ago(5),
            printers: [
              { id: felix.id, name: 'Felix', action: 'clear', readyAt: ago(30) },
              { id: luna.id, name: 'Luna', action: 'clear', readyAt: ago(12) },
            ],
          },
        }),
      }),
    );
    const header = await visitHeader();
    await waitFor(() => expect(header).toHaveTextContent('Time to go'));
    expect(within(header).getByText('Time to go')).toHaveClass('text-clock', 'text-brass');
    expect(within(header).getByRole('link', { name: 'Felix' })).toBeInTheDocument();
    expect(within(header).getByRole('link', { name: 'Luna' })).toBeInTheDocument();
    expect(header).not.toHaveTextContent('Go now');
    expect(header).not.toHaveTextContent('remind');
  });

  it('says how late a visit is next to Time to go, counted from the should-go time', async () => {
    openFarm(
      serve(operator, [felix], {
        visit: visitPlan({
          next: {
            canGoAt: at(0),
            shouldGoAt: ago(35),
            printers: [{ id: felix.id, name: 'Felix', action: 'clear', readyAt: ago(40) }],
          },
        }),
      }),
    );
    const header = await visitHeader();
    await waitFor(() => expect(header).toHaveTextContent('Time to go'));
    expect(within(header).getByText('35 min ago')).toHaveClass('mono', 'text-label', 'text-muted');
  });

  it('says nothing about lateness for less than a minute late', async () => {
    openFarm(
      serve(operator, [felix], {
        visit: visitPlan({
          next: {
            canGoAt: at(0),
            shouldGoAt: ago(0.5),
            printers: [{ id: felix.id, name: 'Felix', action: 'clear', readyAt: ago(40) }],
          },
        }),
      }),
    );
    const header = await visitHeader();
    await waitFor(() => expect(header).toHaveTextContent('Time to go'));
    expect(header).not.toHaveTextContent(/ago/);
  });

  it('says how late a visit is in Ukrainian', async () => {
    activateLocale('uk');
    renderInApp(<FarmOverview />, {
      clock,
      fetch: serve(operator, [felix], {
        visit: visitPlan({
          next: {
            canGoAt: at(0),
            shouldGoAt: ago(35),
            printers: [{ id: felix.id, name: 'Felix', action: 'clear', readyAt: ago(40) }],
          },
        }),
      }),
    });
    await waitFor(async () => expect(await visitHeader()).toHaveTextContent('35 хв тому'));
  });

  it('says Time to go in Ukrainian', async () => {
    activateLocale('uk');
    renderInApp(<FarmOverview />, {
      clock,
      fetch: serve(operator, [felix], {
        visit: visitPlan({
          next: {
            canGoAt: at(0),
            shouldGoAt: at(0),
            printers: [{ id: felix.id, name: 'Felix', action: 'clear', readyAt: ago(30) }],
          },
        }),
      }),
    });
    await waitFor(async () => expect(await visitHeader()).toHaveTextContent('Пора йти'));
  });

  it('names the visit after it, smaller', async () => {
    openFarm(
      serve(operator, [patches], {
        visit: visitPlan({
          next: {
            canGoAt: at(9),
            shouldGoAt: at(9),
            printers: [{ id: patches.id, name: 'Patches', action: 'clear', readyAt: at(9) }],
          },
          after: {
            canGoAt: at(52),
            shouldGoAt: at(52),
            printers: [
              { id: 'a', name: 'Socks', action: 'clear', readyAt: at(40) },
              { id: 'b', name: 'Tiger', action: 'clear', readyAt: at(52) },
            ],
          },
        }),
      }),
    );
    const header = await visitHeader();
    const label = await within(header).findByText('The visit after');
    const line = label.parentElement;
    expect(line).toHaveTextContent('The visit after00:35Socks and Tiger');
    expect(within(line as HTMLElement).getByText('00:35')).toHaveClass('mono');
  });

  it('shows the visit after with its day when it is most of a day away', async () => {
    openFarm(
      serve(operator, [patches], {
        visit: visitPlan({
          next: {
            canGoAt: at(9),
            shouldGoAt: at(9),
            printers: [{ id: patches.id, name: 'Patches', action: 'clear', readyAt: at(9) }],
          },
          // Wednesday 28 October, 08:00.
          after: {
            canGoAt: at(1937),
            shouldGoAt: at(1937),
            printers: [{ id: 'b', name: 'Tiger', action: 'clear', readyAt: at(1937) }],
          },
        }),
      }),
    );
    const header = await visitHeader();
    const line = (await within(header).findByText('The visit after')).parentElement;
    expect(line).toHaveTextContent('The visit afterWednesday 08:00Tiger');
  });

  it('lists the printers of the visit in the order they become ready, with what each needs', async () => {
    openFarm(
      serve(operator, [luna, felix, patches], {
        visit: visitPlan({
          next: {
            canGoAt: at(40),
            shouldGoAt: at(40),
            printers: [
              { id: felix.id, name: 'Felix', action: 'check', readyAt: ago(31) },
              { id: patches.id, name: 'Patches', action: 'spool_change', readyAt: at(12) },
              { id: 'c', name: 'Tiger', action: 'look', readyAt: at(20) },
              { id: luna.id, name: 'Luna', action: 'clear', readyAt: at(40) },
            ],
          },
        }),
      }),
    );
    const header = await visitHeader();
    const rows = await within(header).findAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      'FelixCheck the printerwaiting since 23:12',
      'PatchesChange the spoolready at 23:55',
      'TigerSee why it pausedready at 00:03',
      'LunaClear the plateready at 00:23',
    ]);
  });

  it('puts what a printer needs under its name, however many lines the name takes', async () => {
    const name = 'Tiger the long-whiskered tabby of the attic';
    openFarm(
      serve(operator, [luna], {
        visit: visitPlan({
          next: {
            canGoAt: at(40),
            shouldGoAt: at(40),
            printers: [{ id: luna.id, name, action: 'clear', readyAt: at(40) }],
          },
        }),
      }),
    );
    const header = await visitHeader();
    const link = await within(header).findByRole('link', { name });
    const action = within(header).getByText('Clear the plate');
    // The action stays in the flow below the name rather than pulled up into the name's box, which
    // a wrapped name fills; the 44 px target comes from a hit area that does not take up room.
    expect(action.className).not.toMatch(/(^|\s)-mt-/);
    expect(link).not.toHaveClass('min-h-11');
    expect(link).toHaveClass('relative', 'before:absolute');
  });

  it('names the people on shift at the visit', async () => {
    const stretch = (name: string | null, from: string, to: string) => ({
      userId: name,
      username: name,
      from,
      to,
      dayEnd: to,
    });
    openFarm(
      serve(operator, [luna], {
        visit: visitPlan({
          next: {
            canGoAt: at(40),
            shouldGoAt: at(40),
            printers: [{ id: luna.id, name: 'Luna', action: 'clear', readyAt: at(40) }],
          },
        }),
        presence: [
          stretch('Bagheera', ago(60), at(30)),
          stretch('Tom', at(30), at(90)),
          stretch('Duchess', at(40), at(90)),
          stretch(null, ago(60), at(90)),
        ],
      }),
    );
    const header = await visitHeader();
    await waitFor(() =>
      expect(header).toHaveTextContent('On shift: Tom until 01:13, Duchess until 01:13'),
    );
    expect(header).not.toHaveTextContent('Bagheera');
    // Both stay as long as the working hours, so those go unsaid.
    expect(header).not.toHaveTextContent('Working hours');
  });

  it('says until when each person is there, the end of the day past a break', async () => {
    openFarm(
      serve(operator, [luna], {
        visit: visitPlan({
          next: {
            canGoAt: at(40),
            shouldGoAt: at(40),
            printers: [{ id: luna.id, name: 'Luna', action: 'clear', readyAt: at(40) }],
          },
        }),
        presence: [
          // Tom's day goes on after a break, until 02:13.
          { userId: 'tom', username: 'Tom', from: ago(60), to: at(60), dayEnd: at(150) },
          { userId: 'duchess', username: 'Duchess', from: at(30), to: at(90), dayEnd: at(90) },
          { userId: null, username: null, from: ago(60), to: at(120), dayEnd: at(120) },
          { userId: 'tom', username: 'Tom', from: at(80), to: at(150), dayEnd: at(150) },
        ],
        breaks: [{ userId: 'tom', username: 'Tom', from: at(60), to: at(80) }],
      }),
    );
    const header = await visitHeader();
    // Whoever leaves first comes first; Tom stays past the working hours, which go unsaid.
    await waitFor(() =>
      expect(header).toHaveTextContent('On shift: Duchess until 01:13, Tom until 02:13'),
    );
    expect(header).not.toHaveTextContent('Working hours');
  });

  it('says when the working hours end when nobody on shift stays that long', async () => {
    openFarm(
      serve(operator, [luna], {
        visit: visitPlan({
          next: {
            canGoAt: at(40),
            shouldGoAt: at(40),
            printers: [{ id: luna.id, name: 'Luna', action: 'clear', readyAt: at(40) }],
          },
        }),
        presence: [
          { userId: null, username: null, from: ago(60), to: at(60), dayEnd: at(120) },
          { userId: 'tom', username: 'Tom', from: ago(60), to: at(90), dayEnd: at(90) },
          { userId: null, username: null, from: at(80), to: at(120), dayEnd: at(120) },
        ],
      }),
    );
    const header = await visitHeader();
    await waitFor(() => expect(header).toHaveTextContent('On shift: Tom until 01:13'));
    expect(header).toHaveTextContent('Working hours until 01:43');
  });

  it('says when the working hours end when nobody is named at the visit', async () => {
    openFarm(
      serve(operator, [luna], {
        visit: visitPlan({
          next: {
            canGoAt: at(40),
            shouldGoAt: at(40),
            printers: [{ id: luna.id, name: 'Luna', action: 'clear', readyAt: at(40) }],
          },
        }),
        presence: [{ userId: null, username: null, from: ago(60), to: at(120), dayEnd: at(120) }],
      }),
    );
    const header = await visitHeader();
    await waitFor(() => expect(header).toHaveTextContent('Working hours until 01:43'));
    expect(header).not.toHaveTextContent('On shift');
  });

  it('says nothing of the shift when nobody is there at the visit', async () => {
    openFarm(
      serve(operator, [luna], {
        visit: visitPlan({
          next: {
            canGoAt: at(40),
            shouldGoAt: at(40),
            printers: [{ id: luna.id, name: 'Luna', action: 'clear', readyAt: at(40) }],
          },
        }),
      }),
    );
    const header = await visitHeader();
    await within(header).findByRole('listitem');
    expect(header).not.toHaveTextContent('On shift');
  });

  it('warns of a near miss with what staying saves', async () => {
    openFarm(
      serve(operator, [luna], {
        visit: visitPlan({
          next: {
            canGoAt: at(17),
            shouldGoAt: at(17),
            printers: [{ id: felix.id, name: 'Felix', action: 'clear', readyAt: at(17) }],
          },
          nearMisses: [
            {
              id: luna.id,
              name: 'Luna',
              readyAt: at(78),
              leavesAt: at(77),
              clearedAt: at(78 + 15 * 60),
            },
          ],
        }),
      }),
    );
    const header = await visitHeader();
    await waitFor(() =>
      expect(header).toHaveTextContent(
        'Luna is ready at 01:01, 1 min after the farm empties. Staying until 01:02 saves 15 h of idling.',
      ),
    );
  });

  it('gives a saving under an hour in minutes', async () => {
    openFarm(
      serve(operator, [luna], {
        visit: visitPlan({
          next: {
            canGoAt: at(17),
            shouldGoAt: at(17),
            printers: [{ id: felix.id, name: 'Felix', action: 'clear', readyAt: at(17) }],
          },
          nearMisses: [
            { id: luna.id, name: 'Luna', readyAt: at(78), leavesAt: at(77), clearedAt: at(123) },
          ],
        }),
      }),
    );
    const header = await visitHeader();
    await waitFor(() => expect(header).toHaveTextContent('saves 45 min of idling.'));
  });

  it('says when a near miss has nobody to clear it for days', async () => {
    openFarm(
      serve(operator, [luna], {
        visit: visitPlan({
          next: {
            canGoAt: at(17),
            shouldGoAt: at(17),
            printers: [{ id: felix.id, name: 'Felix', action: 'clear', readyAt: at(17) }],
          },
          nearMisses: [
            { id: luna.id, name: 'Luna', readyAt: at(78), leavesAt: at(68), clearedAt: null },
          ],
        }),
      }),
    );
    const header = await visitHeader();
    await waitFor(() =>
      expect(header).toHaveTextContent(
        'Luna is ready at 01:01, 10 min after the farm empties. Nobody is scheduled for the next two days; staying until 01:02 clears it.',
      ),
    );
  });

  it('notes the viewer’s own times when they differ', async () => {
    openFarm(
      serve(operator, [luna], {
        visit: visitPlan({
          next: {
            canGoAt: at(17),
            shouldGoAt: at(27),
            printers: [{ id: luna.id, name: 'Luna', action: 'clear', readyAt: at(17) }],
          },
          yours: { canGoAt: at(32), shouldGoAt: at(37) },
        }),
      }),
    );
    const header = await visitHeader();
    await waitFor(() => expect(header).toHaveTextContent('With your settings: 00:15'));
    // The reminder follows the person's own values, the plan the shift's.
    expect(header).toHaveTextContent('I’ll remind you at 00:20');
    expect(header).toHaveTextContent('00:00');
  });

  it('notes the viewer’s own call time when only that differs', async () => {
    openFarm(
      serve(operator, [luna], {
        visit: visitPlan({
          next: {
            canGoAt: at(17),
            shouldGoAt: at(17),
            printers: [{ id: luna.id, name: 'Luna', action: 'clear', readyAt: at(17) }],
          },
          yours: { canGoAt: at(17), shouldGoAt: at(37) },
        }),
      }),
    );
    const header = await visitHeader();
    await waitFor(() => expect(header).toHaveTextContent('With your settings: 00:20'));
  });

  it('adds no note when the viewer’s values give the same times', async () => {
    openFarm(
      serve(operator, [luna], {
        visit: visitPlan({
          next: {
            canGoAt: at(17),
            shouldGoAt: at(17),
            printers: [{ id: luna.id, name: 'Luna', action: 'clear', readyAt: at(17) }],
          },
        }),
      }),
    );
    const header = await visitHeader();
    await within(header).findByRole('listitem');
    expect(header).not.toHaveTextContent('With your settings');
  });

  it('shows the next scheduled presence when no visit is planned', async () => {
    openFarm(
      serve(operator, [printer()], {
        visit: visitPlan(),
        presence: [
          // Past the default 48 hours of `GET /api/presence`, as after a weekend off.
          { userId: 'tom', username: 'Tom', from: at(3377), to: at(3857) },
          { userId: 'duchess', username: 'Duchess', from: at(3377), to: at(3500) },
          { userId: null, username: null, from: at(3377), to: at(3857) },
        ],
      }),
    );
    const header = await visitHeader();
    await waitFor(() =>
      expect(header).toHaveTextContent('Next at the farm: Thursday 08:00, Tom and Duchess'),
    );
  });

  it('says who is on a break and until when, instead of when someone comes next', async () => {
    openFarm(
      serve(operator, [printer()], {
        visit: visitPlan(),
        presence: [{ userId: 'tom', username: 'Tom', from: at(57), to: at(500) }],
        breaks: [{ userId: 'tom', username: 'Tom', from: ago(43), to: at(57) }],
      }),
    );
    const header = await visitHeader();
    await waitFor(() => expect(header).toHaveTextContent('On a break until 00:40: Tom'));
    expect(header).not.toHaveTextContent('Next at the farm');
  });

  it('names the people on a break at the visit apart from those on shift', async () => {
    openFarm(
      serve(operator, [luna], {
        visit: visitPlan({
          next: {
            canGoAt: at(40),
            shouldGoAt: at(40),
            printers: [{ id: luna.id, name: 'Luna', action: 'clear', readyAt: at(40) }],
          },
        }),
        presence: [
          { userId: 'tom', username: 'Tom', from: ago(60), to: at(70), dayEnd: at(70) },
          { userId: 'duchess', username: 'Duchess', from: ago(60), to: at(20), dayEnd: at(90) },
          { userId: null, username: null, from: ago(60), to: at(80), dayEnd: at(80) },
          { userId: 'duchess', username: 'Duchess', from: at(60), to: at(90), dayEnd: at(90) },
        ],
        breaks: [{ userId: 'duchess', username: 'Duchess', from: at(20), to: at(60) }],
      }),
    );
    const header = await visitHeader();
    await waitFor(() => expect(header).toHaveTextContent('On shift: Tom until 00:53'));
    expect(header).toHaveTextContent('On a break until 00:43: Duchess');
    // Duchess comes back from her break and stays past the working hours.
    expect(header).not.toHaveTextContent('Working hours');
  });

  it('names only the time of the next presence when it is the staffed hours', async () => {
    openFarm(
      serve(operator, [printer()], {
        visit: visitPlan(),
        presence: [{ userId: null, username: null, from: at(497), to: at(977) }],
      }),
    );
    const header = await visitHeader();
    await waitFor(() => expect(header).toHaveTextContent('Next at the farm: 08:00'));
  });

  it('does not say when someone comes next while someone is there', async () => {
    openFarm(
      serve(operator, [printer()], {
        visit: visitPlan(),
        presence: [
          { userId: 'tom', username: 'Tom', from: ago(60), to: at(60) },
          { userId: 'duchess', username: 'Duchess', from: at(497), to: at(977) },
        ],
      }),
    );
    const header = await visitHeader();
    await waitFor(() => expect(header).toHaveTextContent('Nothing to collect'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(header).not.toHaveTextContent('Next at the farm');
  });

  it('says there is nothing to collect, with the earliest print end', async () => {
    const tiger = printing({ id: 't', name: 'Tiger', place: cell(0, 1) }, 3600);
    openFarm(serve(operator, [tiger, patches], { visit: visitPlan() }));
    const header = await visitHeader();
    await waitFor(() => expect(header).toHaveTextContent('Nothing to collect'));
    expect(header).toHaveTextContent('The first print ends at 23:52');
    expect(header).not.toHaveTextContent('Go now');
  });

  it('counts a print still warming up in the earliest print end', async () => {
    const tiger = printing({ id: 't', name: 'Tiger', place: cell(0, 1) }, 3600);
    openFarm(serve(operator, [{ ...tiger, state: 'heating' }], { visit: visitPlan() }));
    const header = await visitHeader();
    await waitFor(() => expect(header).toHaveTextContent('The first print ends at 00:43'));
  });

  it('says only that there is nothing to collect when nothing prints', async () => {
    openFarm(serve(operator, [printer()], { visit: visitPlan() }));
    const header = await visitHeader();
    await waitFor(() => expect(header).toHaveTextContent('Nothing to collect'));
    expect(header).not.toHaveTextContent('print ends');
  });

  it('lets you go but calls nobody while the printers are within the idle allowance', async () => {
    const idle: Visit['printers'] = [
      { id: felix.id, name: 'Felix', action: 'clear', readyAt: ago(30) },
      { id: luna.id, name: 'Luna', action: 'clear', readyAt: ago(12) },
    ];
    openFarm(
      serve(operator, [felix, luna], {
        visit: visitPlan({
          idleAllowance: 2,
          next: { canGoAt: at(0), shouldGoAt: null, printers: idle },
          idleWithinAllowance: idle,
        }),
      }),
    );
    const header = await visitHeader();
    await waitFor(() => expect(header).toHaveTextContent('Go now'));
    expect(within(header).getByRole('link', { name: 'Felix' })).toBeInTheDocument();
    expect(header).toHaveTextContent('Nobody is called: 2 printers idle, within the allowance');
    expect(header).not.toHaveTextContent('Time to go');
    expect(header).not.toHaveTextContent('remind');
  });

  it('names the printers left out of the visit by a print block', async () => {
    openFarm(
      serve(operator, [luna], {
        visit: visitPlan({
          blocked: [{ id: luna.id, name: 'Luna', action: 'clear', readyAt: ago(30) }],
        }),
      }),
    );
    const header = await visitHeader();
    await waitFor(() => expect(header).toHaveTextContent('Blocked: Luna'));
  });

  it('calls nobody for printers within the allowance that are not ready yet', async () => {
    openFarm(
      serve(operator, [patches], {
        visit: visitPlan({
          idleAllowance: 2,
          next: {
            canGoAt: at(9),
            shouldGoAt: null,
            printers: [{ id: patches.id, name: 'Patches', action: 'clear', readyAt: at(9) }],
          },
        }),
      }),
    );
    const header = await visitHeader();
    await waitFor(() => expect(header).toHaveTextContent('23:52'));
    expect(header).toHaveTextContent('Nobody is called, within the idle allowance');
  });

  it.each([
    [1, 'Нікого не кличемо: 1 принтер простоює, у межах дозволеного'],
    [2, 'Нікого не кличемо: 2 принтери простоюють, у межах дозволеного'],
    [5, 'Нікого не кличемо: 5 принтерів простоюють, у межах дозволеного'],
  ])('counts %i idle printers with the Ukrainian plural', async (count, text) => {
    activateLocale('uk');
    const idle: Visit['printers'] = Array.from({ length: count }, (_, i) => ({
      id: `kitten-${i}`,
      name: `Kitten ${i + 1}`,
      action: 'clear',
      readyAt: ago(5),
    }));
    renderInApp(<FarmOverview />, {
      clock,
      fetch: serve(operator, [patches], {
        visit: visitPlan({
          idleAllowance: count,
          next: { canGoAt: at(0), shouldGoAt: null, printers: idle },
          idleWithinAllowance: idle,
        }),
      }),
    });
    await waitFor(async () => expect(await visitHeader()).toHaveTextContent(text));
  });

  it('says so when the visit cannot be loaded', async () => {
    const server = serve(operator, [patches]);
    const fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = input instanceof Request ? input : new Request(input, init);
        if (new URL(request.url).pathname === '/api/visit') {
          return new Response('{}', { status: 500 });
        }
        return server(request);
      },
      { calls: server.calls },
    );
    renderInApp(<FarmOverview />, { clock, fetch });
    const header = await visitHeader();
    await waitFor(() => expect(header).toHaveTextContent('Could not load the next visit.'));
  });

  it('shows the last known visit while the event stream is down', async () => {
    renderInApp(<FarmOverview />, {
      clock,
      fetch: serve(operator, [patches], {
        visit: visitPlan({
          next: {
            canGoAt: at(9),
            shouldGoAt: at(9),
            printers: [{ id: patches.id, name: 'Patches', action: 'clear', readyAt: at(9) }],
          },
        }),
      }),
      live: { status: 'offline', lastMessageAt: new Date('2026-10-26T23:40:00Z') },
    });
    const header = await visitHeader();
    await waitFor(() => expect(header).toHaveTextContent('23:52'));
    const wrapper = header.closest('[data-stale]');
    expect(wrapper).toHaveAttribute('data-stale', 'true');
    expect(wrapper).toHaveTextContent('Last known at 23:40');
  });

  it('comes first, before Needs you and the places, so a phone opens on it', async () => {
    openFarm(serve(operator, [luna, patches]));
    const header = await visitHeader();
    const list = await needsYou();
    const places = screen.getByRole('region', { name: 'Places' });
    expect(header.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(list.compareDocumentPosition(places) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('farm page: what needs you', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('offers to explain a stop beside its check, and stays on the page', async () => {
    const stopped = printer({
      ...luna,
      needsCheck: { reason: 'klipper_error' },
      warnings: [
        {
          id: '00000000-0000-4000-8000-0000000000e1',
          condition: 'klipper_shutdown',
          subject: null,
          severity: 'critical',
          message: "Lost communication with MCU 'mcu'",
          value: null,
          raisedAt: ago(12),
        },
      ],
    });
    openFarm(serve(operator, [stopped, oreo]));
    const list = await needsYou();
    expect(within(list).getByRole('button', { name: 'Mark Luna as checked' })).toBeInTheDocument();
    expect(within(list).getAllByRole('button', { name: /^Explain/ })).toHaveLength(1);
    await userEvent.click(within(list).getByRole('button', { name: 'Explain why Luna stopped' }));
    expect(await screen.findByRole('dialog', { name: 'Why Luna stopped' })).toBeInTheDocument();
    expect(list).toBeInTheDocument();
  });

  it('groups what needs you by what to do, each row with its details', async () => {
    openFarm(serve(operator, [whiskers, patches, tabby, felix, biscuit, oreo, luna]));
    const list = await needsYou();
    const groups = within(list).getAllByRole('list');
    expect(groups.map(accessibleName)).toEqual([
      'Check',
      'Clear the plate',
      'Load filament',
      'Paused',
      'Past estimate',
    ]);
    expect(list).toHaveTextContent(/^Needs you 6/);
    const names = (group: HTMLElement) =>
      within(group)
        .getAllByRole('listitem')
        .map((row) => within(row).getAllByRole('link')[0]?.textContent);
    const [check, clear, load, paused, past] = groups as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ];
    expect(names(check)).toEqual(['Luna', 'Oreo']);
    expect(within(list).getAllByRole('heading', { level: 3 })[0]).toHaveTextContent('Check2');
    const [lunaRow] = within(check).getAllByRole('listitem');
    expect(lunaRow).toHaveTextContent('Print cancelled');
    expect(lunaRow).toHaveTextContent('Cat tower');
    expect(lunaRow).toHaveTextContent('waiting 12 min');
    // The heading says what to do; the rows no longer repeat the state.
    expect(lunaRow).not.toHaveTextContent('Needs a check');
    expect(names(clear)).toEqual(['Felix']);
    expect(clear).not.toHaveTextContent('Finished, clear the plate');
    expect(names(load)).toEqual(['Biscuit']);
    expect(within(load).getByRole('listitem')).toHaveTextContent('Paused at 64%');
    expect(within(load).getByRole('link', { name: 'Open Biscuit' })).toBeInTheDocument();
    expect(names(paused)).toEqual(['Tabby']);
    const tabbyRow = within(paused).getByRole('listitem');
    expect(tabbyRow).toHaveTextContent('23%');
    expect(tabbyRow).not.toHaveTextContent('Paused');
    expect(names(past)).toEqual(['Whiskers']);
    expect(within(past).getByRole('listitem')).toHaveTextContent('Past estimate by 20 min');
    // A print still on time is not something that needs you.
    expect(within(list).queryByText('Patches')).toBeNull();
  });

  it('asks "Spool replaced?" under Load filament with Yes and No, while the print runs on', async () => {
    const asked = printing(
      {
        id: '00000000-0000-4000-8000-00000000001b',
        name: 'Mittens',
        place: cell(2, 1),
        spoolQuestion: { since: '2026-10-26T23:44:00Z', spoolId: '57' },
      },
      3600,
    );
    openFarm(serve(operator, [asked]));
    const list = await needsYou();
    const [load] = within(list).getAllByRole('list') as [HTMLElement];
    expect(accessibleName(load)).toBe('Load filament');
    const row = within(load).getByRole('listitem');
    expect(row).toHaveTextContent('The print went on after a runout. Spool replaced?');
    expect(
      within(row).getByRole('button', { name: 'Yes, the spool on Mittens was replaced' }),
    ).toBeInTheDocument();
    expect(
      within(row).getByRole('button', { name: 'No, the same spool is on Mittens' }),
    ).toBeInTheDocument();
  });

  describe('a start that waits for a confirmation', () => {
    const ginger = printer({
      id: '00000000-0000-4000-8000-00000000001a',
      name: 'Ginger',
      place: cell(2, 2),
    });
    const awaiting = (overrides: Partial<Decision> = {}) =>
      schedulerDecision({
        printerId: ginger.id,
        outcome: 'waiting',
        start: schedulerStart({ awaitsConfirmation: ['pause_change'] }),
        ...overrides,
      });
    it('gets its own group after the plates to clear, with the plate and why', async () => {
      openFarm(serve(operator, [luna, felix, ginger], { decisions: [awaiting()] }));
      const list = await needsYou();
      await waitFor(() =>
        expect(within(list).getAllByRole('list').map(accessibleName)).toEqual([
          'Check',
          'Clear the plate',
          'Confirm start',
        ]),
      );
      expect(list).toHaveTextContent(/^Needs you 3/);
      const group = within(list).getByRole('list', { name: 'Confirm start' });
      const row = within(group).getByRole('listitem');
      expect(row).toHaveTextContent('Ginger');
      expect(row).toHaveTextContent('Cat tower');
      expect(row).toHaveTextContent('Laser mouse shells');
      expect(row).toHaveTextContent('filament change at a pause');

      const user = userEvent.setup();
      await user.click(within(row).getByRole('button', { name: 'Confirm the start on Ginger' }));
      expect(
        await screen.findByRole('dialog', { name: 'Confirm the start on Ginger' }),
      ).toBeInTheDocument();
    });

    it('shows a person without printers.operate the start but no button', async () => {
      openFarm(serve(viewer, [ginger], { decisions: [awaiting()] }));
      const list = await needsYou();
      const group = await within(list).findByRole('list', { name: 'Confirm start' });
      expect(within(group).getByRole('listitem')).toHaveTextContent('Ginger');
      expect(within(group).queryByRole('button')).toBeNull();
    });

    it('leaves out confirmed starts and starts that do not wait', async () => {
      const confirmed = awaiting({
        start: schedulerStart({
          awaitsConfirmation: ['block'],
          confirmation: { confirmedAt: ago(1), confirmedBy: 'Tom' },
        }),
      });
      const fetch = serve(operator, [ginger, felix], {
        decisions: [confirmed, awaiting({ printerId: felix.id, outcome: 'started' })],
      });
      openFarm(fetch);
      const list = await needsYou();
      await waitFor(() =>
        expect(fetch.calls.some((call) => call.path === '/api/scheduler/decisions')).toBe(true),
      );
      expect(within(list).getAllByRole('list').map(accessibleName)).toEqual(['Clear the plate']);
      expect(list).toHaveTextContent(/^Needs you 1/);
    });
  });

  describe('the plates that wait for a filament while the printers print the rest', () => {
    const linker = me({ permissions: [...operator.permissions, 'filaments.map'] });
    const mode: SchedulerModeState = { mode: 'on', changedAt: null, changedBy: null };
    const profile = { id: 'fp1', name: 'Tabby PETG 20 December' };
    const waiting = (name: string, overrides: Partial<WaitingPlate> = {}): WaitingPlate => ({
      queue: { id: 'queue-day', name: null, preset: 'day' },
      rowId: `row of ${name}`,
      order: null,
      plate: { id: name, name },
      profiles: [{ ...profile, why: 'filament_unmapped', loaded: [] }],
      printers: [{ id: whiskers.id, name: whiskers.name }],
      ...overrides,
    });

    it('are one row per profile, with the plates, the order’s date and the way to link', async () => {
      const order = { id: 'o1', name: 'Cat café', deadline: '2026-12-30T12:00:00.000Z' };
      openFarm(
        serve(linker, [whiskers, tabby], {
          mode,
          waitingPlates: [waiting('Wand handles x4', { order }), waiting('Feather clips x24')],
        }),
      );
      const list = await needsYou();
      const group = await within(list).findByRole('list', { name: 'Link filaments' });
      const row = within(group).getByRole('listitem');
      expect(row).toHaveTextContent('Tabby PETG 20 December');
      expect(row).toHaveTextContent('The farm does not know which filaments suit this profile.');
      expect(row).toHaveTextContent('Waiting in the queue: Wand handles x4 and Feather clips x24.');
      expect(row).toHaveTextContent('The order Cat café needs it by December 30.');
      expect(within(row).getByRole('link')).toHaveAttribute('href', '/filaments?section=profiles');
    });

    it('say what is loaded when the profile is linked to others', async () => {
      const profiles = [
        { ...profile, why: 'filament_not_linked' as const, loaded: ['Cat PETG White', null] },
      ];
      openFarm(
        serve(linker, [whiskers], {
          mode,
          waitingPlates: [waiting('Wand handles x4', { profiles })],
        }),
      );
      const group = await within(await needsYou()).findByRole('list', { name: 'Link filaments' });
      expect(group).toHaveTextContent(
        'This profile is not linked to what is loaded: Cat PETG White.',
      );
    });

    it('are not listed twice while a printer already waits with the same profile', async () => {
      const decision = schedulerDecision({
        printerId: whiskers.id,
        outcome: 'waiting',
        start: schedulerStart({
          awaitsConfirmation: ['filament_unmapped'],
          unmappedSlots: [
            { slot: 0, filamentProfileId: profile.id, filamentProfileName: profile.name },
          ],
        }),
      });
      const fetch = serve(linker, [whiskers, tabby], {
        mode,
        decisions: [decision],
        waitingPlates: [waiting('Wand handles x4')],
      });
      openFarm(fetch);
      const list = await needsYou();
      const asked = await within(list).findByRole('list', { name: 'Confirm start' });
      expect(asked).toHaveTextContent(
        'the farm does not know which filaments suit “Tabby PETG 20 December”',
      );
      await waitFor(() =>
        expect(fetch.calls.some((call) => call.path === '/api/scheduler/waiting-plates')).toBe(
          true,
        ),
      );
      expect(within(list).queryByRole('list', { name: 'Link filaments' })).toBeNull();
    });

    it('are not asked for by a person who may not link filaments', async () => {
      const fetch = serve(operator, [whiskers], {
        mode,
        next: [],
        waitingPlates: [waiting('Wand handles x4')],
      });
      openFarm(fetch);
      const list = await needsYou();
      await waitFor(() =>
        expect(fetch.calls.some((call) => call.path === '/api/scheduler/next')).toBe(true),
      );
      expect(within(list).queryByRole('list', { name: 'Link filaments' })).toBeNull();
      expect(fetch.calls.some((call) => call.path === '/api/scheduler/waiting-plates')).toBe(false);
    });
  });

  it('lists the groups in the order the person’s settings give', async () => {
    openFarm(
      serve(operator, [whiskers, tabby, felix, luna], {
        settings: { attentionGroupOrder: ['overrun', 'paused', 'load_filament', 'clear', 'check'] },
      }),
    );
    const list = await needsYou();
    await waitFor(() =>
      expect(within(list).getAllByRole('list').map(accessibleName)).toEqual([
        'Past estimate',
        'Paused',
        'Clear the plate',
        'Check',
      ]),
    );
  });

  it('hides the groups nobody is in', async () => {
    openFarm(serve(operator, [felix, tabby]));
    const list = await needsYou();
    expect(within(list).getAllByRole('list').map(accessibleName)).toEqual([
      'Clear the plate',
      'Paused',
    ]);
  });

  it('names the groups in Ukrainian', async () => {
    activateLocale('uk');
    renderInApp(<FarmOverview />, {
      clock,
      fetch: serve(operator, [whiskers, tabby, felix, biscuit, luna]),
    });
    const list = await screen.findByRole('region', { name: /Потребують вас/ });
    await waitFor(() => expect(within(list).getAllByRole('list')).toHaveLength(5));
    expect(within(list).getAllByRole('list').map(accessibleName)).toEqual([
      'Перевірити',
      'Зняти друк',
      'Заправити філамент',
      'На паузі',
      'Довше за оцінку',
    ]);
    expect(within(list).getByRole('list', { name: 'Заправити філамент' })).toHaveTextContent(
      'На паузі на 64%',
    );
  });

  it('marks one printer as checked from its row and refreshes the visit', async () => {
    const server = serve(operator, [luna, oreo]);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = input instanceof Request ? input : new Request(input, init);
        if (request.method === 'POST') await gate;
        return server(request);
      },
      { calls: server.calls },
    );
    openFarm(fetch);
    const user = userEvent.setup();

    const list = await needsYou();
    const visits = () => fetch.calls.filter((call) => call.path === '/api/visit').length;
    await waitFor(() => expect(visits()).toBe(1));
    const lunaButton = within(list).getByRole('button', { name: 'Mark Luna as checked' });
    await user.click(lunaButton);
    expect(lunaButton).toHaveAttribute('data-pending', 'true');
    // The other row stays usable while the first confirmation is on its way.
    expect(within(list).getByRole('button', { name: 'Mark Oreo as checked' })).not.toHaveAttribute(
      'data-pending',
    );

    release();
    await waitFor(() =>
      expect(within(list).queryByRole('button', { name: 'Mark Luna as checked' })).toBeNull(),
    );
    expect(fetch.calls).toContainEqual({
      method: 'POST',
      path: '/api/printers/needs-check/clear',
      body: { ids: [luna.id] },
    });
    await waitFor(() => expect(visits()).toBe(2));
  });

  it('marks every waiting check at once after asking, in one request (spec 4.2.13)', async () => {
    const fetch = serve(operator, [luna, oreo, felix]);
    openFarm(fetch);
    const user = userEvent.setup();

    const list = await needsYou();
    // The bulk action belongs to the checks, beside their group heading.
    const checks = within(list).getByRole('list', { name: 'Check' }).parentElement as HTMLElement;
    expect(within(checks).getByRole('heading', { level: 3 })).toHaveTextContent('Check2');
    await user.click(within(checks).getByRole('button', { name: 'Mark all 2 as checked' }));
    const dialog = await screen.findByRole('dialog', { name: 'Mark 2 printers as checked?' });
    expect(dialog).toHaveTextContent('Luna and Oreo');
    expect(fetch.calls.some((call) => call.method === 'POST')).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Mark as checked' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(fetch.calls.filter((call) => call.method === 'POST')).toEqual([
      {
        method: 'POST',
        path: '/api/printers/needs-check/clear',
        body: { ids: [luna.id, oreo.id] },
      },
    ]);
    await waitFor(() =>
      expect(within(list).queryByRole('button', { name: /as checked/ })).toBeNull(),
    );
  });

  it('keeps the dialog open with the error when marking all fails', async () => {
    openFarm(serve(operator, [luna, oreo], { clearFails: true }));
    const user = userEvent.setup();

    await user.click(
      within(await needsYou()).getByRole('button', { name: 'Mark all 2 as checked' }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Mark 2 printers as checked?' });
    await user.click(within(dialog).getByRole('button', { name: 'Mark as checked' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Could not mark the printers as checked. Try again.',
    );
  });

  it('offers marking all only for two checks or more, and only to an operator', async () => {
    const { unmount } = openFarm(serve(operator, [luna, felix]));
    await needsYou();
    expect(screen.getByRole('button', { name: 'Mark Luna as checked' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Mark all/ })).toBeNull();
    unmount();

    openFarm(serve(viewer, [luna, oreo]));
    await needsYou();
    expect(screen.queryByRole('button', { name: /Mark all/ })).toBeNull();
  });

  it.each([
    [2, 'Позначити всі 2 принтери як перевірені'],
    [5, 'Позначити всі 5 принтерів як перевірені'],
  ])('names %i checks with the Ukrainian plural', async (count, label) => {
    activateLocale('uk');
    const list = Array.from({ length: count }, (_, i) =>
      printer({
        id: `00000000-0000-4000-8000-00000000009${i}`,
        name: `Kitten ${i + 1}`,
        place: null,
        needsCheck: { reason: 'first_connection' },
        waitingSince: ago(5),
      }),
    );
    renderInApp(<FarmOverview />, { clock, fetch: serve(operator, list) });
    expect(await screen.findByRole('button', { name: label })).toBeInTheDocument();
  });

  it('gives a row with nothing to confirm a way into the printer', async () => {
    const paused = printer({
      id: '00000000-0000-4000-8000-000000000017',
      name: 'Tiger',
      place: null,
      state: 'paused',
      waitingSince: ago(2),
    });
    openFarm(serve(operator, [paused]));
    const list = await needsYou();
    expect(within(list).getByRole('link', { name: 'Open Tiger' })).toHaveAttribute(
      'href',
      `/printers/${paused.id}`,
    );
    expect(within(list).queryByRole('button')).toBeNull();
  });

  it('marks a plate as cleared from its row, and the row leaves Needs you', async () => {
    const fetch = serve(operator, [felix, oreo]);
    openFarm(fetch);
    const user = userEvent.setup();

    const list = await needsYou();
    const visits = () => fetch.calls.filter((call) => call.path === '/api/visit').length;
    await waitFor(() => expect(visits()).toBe(1));
    const button = within(list).getByRole('button', { name: 'Mark Felix as cleared' });
    expect(button).toHaveTextContent('Cleared');
    await user.click(button);

    await waitFor(() => expect(within(list).queryByText('Felix')).toBeNull());
    expect(fetch.calls).toContainEqual({
      method: 'POST',
      path: '/api/printers/plate-cleared',
      body: { printers: [{ id: felix.id }] },
    });
    await waitFor(() => expect(visits()).toBe(2));
  });

  it('asks for the check first when a printer also has a plate to clear', async () => {
    openFarm(serve(operator, [{ ...felix, needsCheck: { reason: 'print_failed' } }]));
    const list = await needsYou();
    expect(within(list).getByRole('button', { name: 'Mark Felix as checked' })).toBeInTheDocument();
    expect(within(list).queryByRole('button', { name: 'Mark Felix as cleared' })).toBeNull();
  });

  it('says so when clearing a plate fails, and keeps the row', async () => {
    openFarm(serve(operator, [felix], { clearFails: true }));
    const user = userEvent.setup();
    const list = await needsYou();
    await pressWhenEnabled(
      user,
      within(list).getByRole('button', { name: 'Mark Felix as cleared' }),
    );
    expect(await within(list).findByRole('alert')).toHaveTextContent(
      'Could not mark the plate as cleared. Try again.',
    );
    expect(within(list).getByText('Felix')).toBeInTheDocument();
  });

  it('lists a cooling plate after the ready ones with when it is ready, and lets it be cleared', async () => {
    const kitty = printer({
      id: '00000000-0000-4000-8000-000000000016',
      name: 'Kitty',
      place: null,
      state: 'awaiting_clear',
      waitingSince: ago(3),
      coolingUntil: at(12),
    });
    openFarm(serve(operator, [kitty, felix]));
    const list = await needsYou();
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((row) => within(row).getAllByRole('link')[0]?.textContent)).toEqual([
      'Felix',
      'Kitty',
    ]);
    expect(rows[1]).toHaveTextContent('Cooling, ready to clear at 23:55');
    expect(rows[1]).not.toHaveTextContent('waiting');
    // Someone may have taken the print off already: the farm records it (spec 4.1.8).
    expect(within(list).getByRole('button', { name: 'Mark Kitty as cleared' })).toBeInTheDocument();
  });

  it('says Cleared in Ukrainian', async () => {
    activateLocale('uk');
    renderInApp(<FarmOverview />, { clock, fetch: serve(operator, [felix]) });
    expect(await screen.findByRole('button', { name: /Felix/ })).toHaveTextContent('Знято');
  });

  it('says so when nothing needs you', async () => {
    openFarm(serve(operator, [patches]));
    expect(await needsYou()).toHaveTextContent('No printer needs you right now.');
  });

  it('leaves the visit to the header and repeats none of it under the list', async () => {
    openFarm(
      serve(operator, [whiskers, patches], {
        visit: visitPlan({
          next: {
            canGoAt: at(0),
            shouldGoAt: at(5),
            printers: [{ id: whiskers.id, name: 'Whiskers', action: 'clear', readyAt: at(0) }],
          },
          after: {
            canGoAt: at(9),
            shouldGoAt: at(9),
            printers: [{ id: patches.id, name: 'Patches', action: 'clear', readyAt: at(9) }],
          },
        }),
      }),
    );
    const header = await visitHeader();
    await waitFor(() => expect(header).toHaveTextContent('Go now'));
    const list = await needsYou();
    expect(list).not.toHaveTextContent('Next');
    expect(list).not.toHaveTextContent('23:52');
    const [row] = within(list).getAllByRole('listitem');
    expect(row).toHaveTextContent('Whiskers');
    expect(row).toHaveTextContent('Past estimate by 20 min');
  });

  it('shows the checks of a location that lost sight of its printers as one task', async () => {
    const lost = (id: string, name: string, minutes: number) =>
      printer({
        id: `00000000-0000-4000-8000-0000000009${id}`,
        name,
        needsCheck: { reason: 'reconnected' },
        waitingSince: ago(minutes),
      });
    openFarm(
      serve(operator, [
        lost('01', 'Mittens', 3),
        lost('02', 'Whiskers', 2),
        lost('03', 'Tigger', 2),
      ]),
    );
    const user = userEvent.setup();

    const list = await needsYou();
    const task = await within(list).findByText('3 printers in Farm need a check');
    const row = task.closest('li') as HTMLElement;
    expect(row).toHaveTextContent('Mittens, Tigger, Whiskers');
    expect(within(list).queryByRole('button', { name: 'Mark Mittens as checked' })).toBeNull();
    const walk = within(row).getByRole('link', { name: 'Walk through 3' });
    expect(walk.getAttribute('href')).toContain('state=check');
    expect(walk.getAttribute('href')).toContain(`place=${FARM_LOCATION.id}`);

    await user.click(within(row).getByRole('button', { name: 'Show all 3' }));
    expect(within(row).getByRole('link', { name: 'Tigger' })).toBeInTheDocument();
  });

  it('keeps every printer in Needs you while a tag narrows the places', async () => {
    const tagged = { ...luna, tags: ['cat-wand'] };
    openFarm(serve(operator, [tagged, oreo, patches]));
    const user = userEvent.setup();

    const list = await needsYou();
    await user.click(await screen.findByRole('button', { name: /^Filters/ }));
    await user.click(await screen.findByRole('button', { name: /Tag/ }));
    await user.click(await screen.findByRole('option', { name: 'cat-wand' }));

    const places = screen.getByRole('region', { name: /^Places/ });
    await waitFor(() => expect(within(places).queryByText('Patches')).toBeNull());
    expect(within(list).getByText('Luna')).toBeInTheDocument();
    expect(within(list).getByText('Oreo')).toBeInTheDocument();
    expect(within(list).getByRole('button', { name: 'Mark all 2 as checked' })).toBeInTheDocument();
  });

  it('leaves an out-of-service printer out of Needs you and Mark all, but keeps it in its place', async () => {
    const away = { ...felix, mode: 'out_of_service' as const };
    const cleo = printer({
      id: '00000000-0000-4000-8000-000000000016',
      name: 'Cleo',
      place: cell(2, 2),
      needsCheck: { reason: 'print_failed' },
      waitingSince: ago(4),
      mode: 'out_of_service',
    });
    openFarm(serve(operator, [luna, oreo, cleo, away]));
    const list = await needsYou();
    expect(within(list).getByRole('button', { name: 'Mark all 2 as checked' })).toBeInTheDocument();
    expect(within(list).queryByText('Felix')).toBeNull();
    expect(within(list).queryByText('Cleo')).toBeNull();
    const table = screen.getByRole('region', { name: 'Sunny table' });
    expect(within(table).getByRole('link', { name: 'Felix' })).toHaveTextContent('Out of service');
  });

  it('shows a viewer the reasons without buttons', async () => {
    openFarm(serve(viewer, [luna, felix]));
    const list = await needsYou();
    expect(within(list).getByText('Luna')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /checked/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /cleared/ })).toBeNull();
    expect(within(list).getByRole('link', { name: 'Open Felix' })).toBeInTheDocument();
  });

  it('comes first, before the places, so a phone opens on it', async () => {
    openFarm(serve(operator, [luna, patches]));
    const list = await needsYou();
    const places = screen.getByRole('region', { name: 'Places' });
    expect(list.compareDocumentPosition(places) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('farm page: places', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('draws one block per place by its kind, under the owner’s names', async () => {
    openFarm(serve(operator, [luna, patches, felix, whiskers]));
    const places = await screen.findByRole('region', { name: 'Places' });
    const rack = within(places).getByRole('region', { name: 'Cat tower' });
    const table = within(places).getByRole('region', { name: 'Sunny table' });
    const floor = within(places).getByRole('region', { name: 'By the door' });
    expect(rack.querySelector('[data-kind="rack"]')).not.toBeNull();
    expect(table.querySelector('[data-kind="table"]')).not.toBeNull();
    expect(floor.querySelector('[data-kind="floor"]')).not.toBeNull();
    expect(within(rack).getByRole('link', { name: 'Luna' })).toBeInTheDocument();
    expect(within(table).getByRole('link', { name: 'Felix' })).toBeInTheDocument();
    expect(within(floor).getByRole('link', { name: 'Whiskers' })).toBeInTheDocument();
  });

  it('keeps the tiles at least 12rem wide, one per row on a phone, and empty cells as tall', async () => {
    openFarm(serve(operator, [luna, patches]));
    const rack = await screen.findByRole('region', { name: 'Cat tower' });
    const grid = rack.querySelector('[data-kind="rack"]');
    expect(grid?.className).toContain('grid-cols-[repeat(auto-fill,minmax(15rem,1fr))]');
    expect(grid?.className).toContain('minmax(12rem,16rem)');
    expect(grid?.querySelector('[aria-hidden="true"].h-24')).not.toBeNull();
  });

  it('puts each printer in its cell, with empty cells kept', async () => {
    openFarm(serve(operator, [luna, patches]));
    const rack = await screen.findByRole('region', { name: 'Cat tower' });
    const cellOf = (name: string) =>
      within(rack).getByRole('link', { name }).closest('[data-cell]') as HTMLElement;
    expect(cellOf('Patches')).toHaveAttribute('data-cell', '0:0');
    expect(cellOf('Luna')).toHaveAttribute('data-cell', '1:1');
    expect(rack.querySelectorAll('[data-cell]')).toHaveLength(12);
  });

  it('labels the rows only when a place has more than one', async () => {
    const pip = printer({ id: 'pip', name: 'Pip', place: on(lowShelf, 0, 1) });
    openFarm(serve(operator, [luna, pip], { places: [tower, lowShelf] }));
    const tall = await screen.findByRole('region', { name: 'Cat tower' });
    const low = screen.getByRole('region', { name: 'Low shelf' });
    expect([...tall.querySelectorAll('[data-row-label]')].map((el) => el.textContent)).toEqual([
      'A',
      'B',
      'C',
    ]);
    expect(low.querySelectorAll('[data-row-label]')).toHaveLength(0);
  });

  it('makes the whole tile the way into the printer, with two lines of state', async () => {
    openFarm(serve(operator, [patches, luna]));
    const rack = await screen.findByRole('region', { name: 'Cat tower' });
    const tile = within(rack).getByRole('link', { name: 'Patches' });
    expect(tile).toHaveAttribute('href', `/printers/${patches.id}`);
    expect(tile).toHaveTextContent('62%');
    expect(tile).toHaveTextContent('23:52');
    expect(within(rack).getByRole('link', { name: 'Luna' })).toHaveAccessibleDescription(
      'Needs a check',
    );
  });

  it('lists printers without a place under Unplaced, without buttons', async () => {
    openFarm(serve(manager, [luna, oreo]));
    const unplaced = await screen.findByRole('region', { name: 'Unplaced' });
    expect(within(unplaced).getByRole('link', { name: 'Oreo' })).toBeInTheDocument();
    expect(within(unplaced).queryByRole('link', { name: 'Luna' })).toBeNull();
    // The only button is the phone's collapse toggle.
    const buttons = within(unplaced).getAllByRole('button');
    expect(buttons.every((button) => button.hasAttribute('aria-expanded'))).toBe(true);
  });

  it('collapses each place on a phone with how many printers it holds and how many need you', async () => {
    stubPhone();
    const mittens = printer({ id: 'm', name: 'Mittens', place: on(sunnyTable, 1, 0) });
    openFarm(serve(operator, [felix, mittens, luna]));
    const table = await screen.findByRole('region', { name: 'Sunny table' });
    const toggle = within(table).getByRole('button', {
      name: 'Sunny table · 2 printers, 1 needs you',
    });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const body = document.getElementById(toggle.getAttribute('aria-controls') as string);
    expect(body).not.toBeVisible();
    await userEvent.setup().click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(body).toBeVisible();
    expect(within(table).getByRole('link', { name: 'Mittens' })).toBeInTheDocument();
    expect(toggle).toHaveClass('min-h-11');
  });

  it('keeps every place open on a computer, each folding from its heading', async () => {
    openFarm(serve(operator, [felix, luna]));
    const table = await screen.findByRole('region', { name: 'Sunny table' });
    const toggle = within(table).getByRole('button', { name: 'Sunny table' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle.closest('h3')).not.toBeNull();
    expect(within(table).getByRole('link', { name: 'Felix' })).toBeInTheDocument();
    await userEvent.setup().click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAccessibleName('Sunny table · 1 printer, 1 needs you');
    expect(within(table).queryByRole('link', { name: 'Felix' })).toBeNull();
  });

  it('keeps setup off the page: no Add printer, no Set position', async () => {
    openFarm(serve(manager, [luna, oreo]));
    await needsYou();
    expect(screen.queryByRole('button', { name: 'Add printer' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Set position/ })).toBeNull();
  });

  it('gives a manager a quiet Edit farm entry in the page menu', async () => {
    openFarm(serve(manager, [luna]));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Farm menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit farm' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Edit farm' })).toBeInTheDocument();
  });

  it('offers no farm menu to whoever cannot manage printers', async () => {
    openFarm(serve(operator, [luna]));
    await needsYou();
    expect(screen.queryByRole('button', { name: 'Farm menu' })).toBeNull();
  });

  it.each([
    [1, 0, 'Sunny table · 1 принтер'],
    [3, 2, 'Sunny table · 3 принтери, 2 потребують вас'],
    [4, 1, 'Sunny table · 4 принтери, 1 потребує вас'],
  ])('counts %i printers and %i that need you in Ukrainian', async (count, waiting, label) => {
    activateLocale('uk');
    stubPhone();
    const big = place({ id: SUNNY_ID, name: 'Sunny table', kind: 'table', rows: 2, columns: 3 });
    const list = Array.from({ length: count }, (_, i) =>
      printer({
        id: `p${i}`,
        name: `Kitten ${i + 1}`,
        place: on(big, Math.floor(i / 3), i % 3),
        ...(i < waiting ? { state: 'awaiting_clear', waitingSince: ago(5) } : {}),
      }),
    );
    renderInApp(<FarmOverview />, { clock, fetch: serve(operator, list, { places: [big] }) });
    expect(await screen.findByRole('button', { name: label })).toBeInTheDocument();
  });

  it('counts five and more printers with the Ukrainian many form', async () => {
    activateLocale('uk');
    stubPhone();
    const big = place({ id: SUNNY_ID, name: 'Sunny table', kind: 'table', rows: 2, columns: 3 });
    const list = Array.from({ length: 5 }, (_, i) =>
      printer({
        id: `p${i}`,
        name: `Kitten ${i + 1}`,
        place: on(big, Math.floor(i / 3), i % 3),
        state: 'awaiting_clear',
        waitingSince: ago(5),
      }),
    );
    renderInApp(<FarmOverview />, { clock, fetch: serve(operator, list, { places: [big] }) });
    expect(
      await screen.findByRole('button', { name: 'Sunny table · 5 принтерів, 5 потребують вас' }),
    ).toBeInTheDocument();
  });
});

describe('farm page: access and staleness', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('marks the farm as last known while the event stream is down', async () => {
    renderInApp(<FarmOverview />, {
      clock,
      fetch: serve(operator, [luna, patches]),
      live: { status: 'reconnecting', lastMessageAt: new Date('2026-10-26T23:40:00Z') },
    });
    for (const region of [await needsYou(), screen.getByRole('region', { name: 'Places' })]) {
      const wrapper = region.closest('[data-stale]');
      expect(wrapper).toHaveAttribute('data-stale', 'true');
      expect(wrapper).toHaveTextContent('Last known at 23:40');
    }
  });

  it('shows the farm as live while the stream is live', async () => {
    renderInApp(<FarmOverview />, { clock, fetch: serve(operator, [luna, patches]) });
    await needsYou();
    expect(screen.queryByText(/Last known/)).toBeNull();
  });

  it('tells a user without printers.view that they have no access, without asking for printers', async () => {
    const fetch = serve(me({ roles: ['cat-sitter'], permissions: ['notifications.view'] }), [luna]);
    openFarm(fetch);
    expect(await screen.findByText('You do not have access to printers.')).toBeInTheDocument();
    expect(fetch.calls.some((call) => call.path === '/api/printers')).toBe(false);
    expect(fetch.calls.some((call) => call.path === '/api/visit')).toBe(false);
  });

  it('gives up at once when the server refuses the printers', async () => {
    const refusing = fakeFetch((_method, path) =>
      path === '/api/auth/me'
        ? { status: 200, body: me() }
        : { status: 403, body: { error: 'Forbidden' } },
    );
    openFarm(refusing);
    expect(await screen.findByText('You do not have access to printers.')).toBeInTheDocument();
    expect(refusing.calls.filter((call) => call.path === '/api/printers')).toHaveLength(1);
  });

  it('points a manager of an empty farm to Edit farm', async () => {
    openFarm(serve(manager, []));
    expect(await screen.findByText('No printers yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Edit farm' })).toHaveAttribute('href', '/farm/edit');
  });
});

describe('farm page: on my way (spec 4.8.6a)', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    activateLocale('en');
  });

  const due: Visit = {
    canGoAt: ago(5),
    shouldGoAt: ago(5),
    printers: [{ id: felix.id, name: 'Felix', action: 'clear', readyAt: ago(30) }],
  };
  const socksOnTheWay = {
    locationId: FARM_LOCATION.id,
    userId: '00000000-0000-4000-8000-0000000000bb',
    username: 'socks',
    since: ago(3),
    until: at(27),
    setBy: null,
  };
  const mine = { ...socksOnTheWay, userId: operator.id, username: operator.username };
  const yard = { id: '00000000-0000-4000-8000-0000000000a2', name: 'Yard' };

  /** The farm with a visit due, answering "I'm going" as the server would. */
  function serveGoing(user: Me, onMyWay: VisitPlan['onMyWay'], visits?: VisitResponse) {
    const base = serve(user, [felix], {
      visit: visitPlan({ next: due, onMyWay }),
      visits,
    });
    return Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = input instanceof Request ? input : new Request(input, init);
        const url = new URL(request.url);
        if (url.pathname === '/api/visit/on-my-way') {
          base.calls.push({
            method: request.method,
            path: `${url.pathname}${url.search}`,
            body: null,
          });
          if (request.method === 'POST') {
            const locationId = url.searchParams.get('locationId');
            return Response.json({ onMyWay: { ...mine, locationId, since: at(0), until: at(30) } });
          }
          return new Response(null, { status: 204 });
        }
        return base(request);
      },
      { calls: base.calls },
    );
  }

  it('says who is on the way and since when', async () => {
    openFarm(serveGoing(viewer, socksOnTheWay));
    const header = await visitHeader();
    await waitFor(() => expect(header).toHaveTextContent('socks is on the way since 23:40'));
    expect(within(header).queryByRole('button', { name: 'I’m going' })).toBeNull();
  });

  it('says who said it when someone answered for the person on the way', async () => {
    const said = { ...socksOnTheWay, setBy: { userId: operator.id, username: 'whiskers' } };
    openFarm(serveGoing(viewer, said));
    const header = await visitHeader();
    await waitFor(() => expect(header).toHaveTextContent('Said by whiskers'));
  });

  it('lets someone who can clear plates say they are going', async () => {
    const fetch = serveGoing(operator, null);
    openFarm(fetch);
    const header = await visitHeader();
    const user = userEvent.setup();
    await user.click(await within(header).findByRole('button', { name: 'I’m going' }));
    await waitFor(() => expect(header).toHaveTextContent('You’re on your way'));
    expect(header).toHaveTextContent('Everyone is reminded again at 00:13 if nobody comes by then');
    expect(fetch.calls).toContainEqual({
      method: 'POST',
      path: `/api/visit/on-my-way?locationId=${FARM_LOCATION.id}`,
      body: null,
    });
  });

  it('lets the person on the way take it back', async () => {
    const fetch = serveGoing(operator, mine);
    openFarm(fetch);
    const header = await visitHeader();
    const user = userEvent.setup();
    await user.click(await within(header).findByRole('button', { name: 'Not going' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'DELETE',
        path: `/api/visit/on-my-way?locationId=${FARM_LOCATION.id}`,
        body: null,
      }),
    );
    await waitFor(() => expect(header).not.toHaveTextContent('You’re on your way'));
    expect(within(header).getByRole('button', { name: 'I’m going' })).toBeInTheDocument();
  });

  it('lets the person on the way take it back after losing the right to clear plates', async () => {
    const watcher = me({ roles: ['viewer'], permissions: ['printers.view'] });
    openFarm(serveGoing(watcher, { ...mine, userId: watcher.id }));
    const header = await visitHeader();
    expect(await within(header).findByRole('button', { name: 'Not going' })).toBeInTheDocument();
  });

  it('says so when the server cannot be reached, and lets them try again', async () => {
    const base = serveGoing(operator, null);
    const offline = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = input instanceof Request ? input : new Request(input, init);
        if (new URL(request.url).pathname === '/api/visit/on-my-way') {
          throw new TypeError('Failed to fetch');
        }
        return base(request);
      },
      { calls: base.calls },
    );
    openFarm(offline);
    const header = await visitHeader();
    const user = userEvent.setup();
    const button = await within(header).findByRole('button', { name: 'I’m going' });
    await user.click(button);
    expect(await within(header).findByRole('alert')).toHaveTextContent(
      'Could not reach the server. Try again.',
    );
    expect(button).not.toHaveAttribute('data-pending');
  });

  it('shows one block per location, named only when there are several', async () => {
    const yardPrinter = printer({
      id: '00000000-0000-4000-8000-000000000042',
      name: 'Ginger',
      location: yard,
    });
    const yardDue: Visit = {
      canGoAt: ago(5),
      shouldGoAt: ago(5),
      printers: [{ id: yardPrinter.id, name: 'Ginger', action: 'clear', readyAt: ago(30) }],
    };
    const one = openFarm(serveGoing(operator, null));
    const alone = await visitHeader();
    expect(alone.querySelector('h2')).toHaveTextContent(/^Next visit$/);
    expect(screen.getAllByRole('region', { name: /Next visit/ })).toHaveLength(1);
    one.unmount();

    const visits = {
      locations: [
        { location: FARM_LOCATION, plan: visitPlan({ next: due }) },
        { location: yard, plan: visitPlan({ next: yardDue }) },
      ],
    };
    openFarm(serve(operator, [felix, yardPrinter], { visits }));
    await waitFor(() =>
      expect(screen.getAllByRole('region', { name: /Next visit/ })).toHaveLength(2),
    );
    const blocks = screen.getAllByRole('region', { name: /Next visit/ });
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toHaveAccessibleName('Next visit · Farm');
    expect(blocks[0]).toHaveTextContent('Felix');
    expect(blocks[1]).toHaveAccessibleName('Next visit · Yard');
    expect(blocks[1]).toHaveTextContent('Ginger');
  });

  it('answers for the location of the block where “I’m going” is pressed', async () => {
    const yardDue: Visit = {
      canGoAt: ago(5),
      shouldGoAt: ago(5),
      printers: [{ id: felix.id, name: 'Ginger', action: 'clear', readyAt: ago(30) }],
    };
    const visits = {
      locations: [
        { location: FARM_LOCATION, plan: visitPlan({ next: due }) },
        { location: yard, plan: visitPlan({ next: yardDue }) },
      ],
    };
    const fetch = serveGoing(operator, null, visits);
    openFarm(fetch);
    await waitFor(() =>
      expect(screen.getAllByRole('region', { name: /Next visit/ })).toHaveLength(2),
    );
    const blocks = screen.getAllByRole('region', { name: /Next visit/ });
    const user = userEvent.setup();
    const second = blocks[1] as HTMLElement;
    await user.click(await within(second).findByRole('button', { name: 'I’m going' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: `/api/visit/on-my-way?locationId=${yard.id}`,
        body: null,
      }),
    );
    await waitFor(() => expect(second).toHaveTextContent('You’re on your way'));
    // The other location's block is untouched.
    expect(
      within(blocks[0] as HTMLElement).getByRole('button', { name: 'I’m going' }),
    ).toBeVisible();
  });

  it('says it in Ukrainian', async () => {
    activateLocale('uk');
    renderInApp(<FarmOverview />, { clock, fetch: serveGoing(operator, socksOnTheWay) });
    await waitFor(async () =>
      expect(await visitHeader()).toHaveTextContent('socks уже в дорозі з 23:40'),
    );
    expect(screen.getByRole('button', { name: 'Я йду' })).toBeInTheDocument();
  });
});

describe('farm page: the tag in the address', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const whiskers = printer({
    id: '00000000-0000-4000-8000-000000000021',
    name: 'Whiskers',
    place: cell(0, 1),
    tags: ['tall'],
  });
  const tigger = printer({
    id: '00000000-0000-4000-8000-000000000022',
    name: 'Tigger',
    place: cell(0, 2),
    tags: ['tall'],
  });
  const fluffy = printer({
    id: '00000000-0000-4000-8000-000000000023',
    name: 'Fluffy',
    place: cell(1, 0),
    tags: [],
    needsCheck: { reason: 'print_failed' },
    waitingSince: ago(4),
  });
  const farm = () => serve(operator, [whiskers, tigger, fluffy]);

  function openAt(path: string) {
    const history = createMemoryHistory({ initialEntries: [path] });
    render(<App fetch={farm()} clock={clock} history={history} />);
    return history;
  }

  it('choosing a tag puts it in the address', async () => {
    const history = openAt('/');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: /^Filters/ }));
    await user.click(await screen.findByRole('button', { name: /Tag/ }));
    await user.click(await screen.findByRole('option', { name: 'tall' }));
    await waitFor(() => expect(history.location.search).toBe('?tag=tall'));

    const filters = screen.getByRole('dialog', { name: 'Filters' });
    await user.click(within(filters).getByRole('button', { name: /Tag/ }));
    await user.click(await screen.findByRole('option', { name: 'All' }));
    await waitFor(() => expect(history.location.search).toBe(''));
  });

  it('ticks several states, counts them and shows them as one chip', async () => {
    const history = openAt('/');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: /^Filters/ }));
    const idle = await screen.findByRole('checkbox', { name: /Idle/ });
    expect(idle.closest('label')).toHaveTextContent(/Idle\s*2/);
    await user.click(idle);
    await user.click(screen.getByRole('checkbox', { name: /Needs a check/ }));
    await waitFor(() => expect(history.location.search).toBe('?state=idle%2Ccheck'));
    await user.keyboard('{Escape}');

    const places = screen.getByRole('region', { name: /Places/ });
    expect(within(places).getByRole('heading', { name: /Places\s*3 of 3/ })).toBeInTheDocument();
    const chip = within(places).getByRole('button', { name: /State: Idle, Needs a check/ });
    await user.click(chip);
    await waitFor(() => expect(history.location.search).toBe(''));
  });

  it('opens the filters from the keyboard and Escape brings focus back', async () => {
    openAt('/');
    const user = userEvent.setup();
    const button = await screen.findByRole('button', { name: /^Filters/ });

    button.focus();
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog', { name: 'Filters' });
    await user.tab();
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    await user.keyboard(' ');
    expect(document.activeElement).toBeChecked();
    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Filters' })).toBeNull());
    expect(button).toHaveFocus();
  });

  it('says when no printer fits and clears the filters', async () => {
    const history = openAt('/?state=offline');
    const user = userEvent.setup();
    const places = await screen.findByRole('region', { name: /Places/ });

    expect(await within(places).findByText('No printer fits these filters.')).toBeInTheDocument();
    await user.click(within(places).getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(history.location.search).toBe(''));
    expect(await within(places).findByText('Fluffy')).toBeInTheDocument();
  });

  it('remembers the filters and brings them back on the next visit', async () => {
    const first = openAt('/?tag=tall');
    await screen.findByRole('region', { name: /Places/ });
    expect(first.location.search).toBe('?tag=tall');
    cleanup();

    const again = openAt('/');
    await waitFor(() => expect(again.location.search).toBe('?tag=tall'));
  });

  it('a tag in the address filters the places', async () => {
    openAt('/?tag=tall');
    const list = await needsYou();
    const places = screen.getByRole('region', { name: /^Places/ });

    expect(within(places).getByText('Whiskers')).toBeInTheDocument();
    expect(within(places).getByText('Tigger')).toBeInTheDocument();
    expect(within(places).queryByText('Fluffy')).toBeNull();
    expect(within(list).getByText('Fluffy')).toBeInTheDocument();
  });

  it('a printer opened from a filtered farm keeps the tag', async () => {
    const history = openAt('/?tag=tall');
    const user = userEvent.setup();
    const places = await screen.findByRole('region', { name: /^Places/ });

    await user.click(await within(places).findByRole('link', { name: 'Whiskers' }));

    await waitFor(() => expect(history.location.pathname).toBe(`/printers/${whiskers.id}`));
    expect(history.location.search).toBe('?tag=tall');
  });

  it('"Needs you" opens a printer without the tag', async () => {
    const history = openAt('/?tag=tall');
    const user = userEvent.setup();
    const list = await needsYou();

    await user.click(within(list).getByRole('link', { name: /Fluffy/ }));

    await waitFor(() => expect(history.location.pathname).toBe(`/printers/${fluffy.id}`));
    expect(history.location.search).toBe('');
  });
});
