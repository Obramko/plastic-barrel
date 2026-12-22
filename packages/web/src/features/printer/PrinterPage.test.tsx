import { FakeClock } from '@plastic-barrel/core';
import { QueryClient } from '@tanstack/react-query';
import { createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactNode, useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { Me, Notification, PrinterView } from '../../app/api.ts';
import { PRINTERS_KEY } from '../../app/printers.ts';
import { ME_KEY } from '../../app/session.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import {
  cell,
  fakeFetch,
  me,
  notification,
  place,
  pressWhenEnabled,
  printer,
  printing,
  printRun,
  schedulerDecision,
  schedulerStart,
  visitResponse,
} from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import type { PrintRun } from '../printing/queries.ts';
import type { Decision, NextDecision } from '../scheduler/queries.ts';
import { PrinterDetail } from './PrinterDetail.tsx';

const clock = new FakeClock(new Date('2026-10-26T23:43:00Z'));

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const operator = me();
const viewer = me({ roles: ['viewer'], permissions: ['printers.view'] });
const manager = me({
  roles: ['admin'],
  permissions: ['notifications.view', 'printers.manage', 'printers.operate', 'printers.view'],
});

const luna = printer({
  id: '00000000-0000-4000-8000-000000000021',
  name: 'Luna',
  place: cell(1, 1),
  tags: ['big-bed'],
});

const DOORWAY_ID = '00000000-0000-4000-8000-0000000000c5';
const doorway = place({ id: DOORWAY_ID, name: 'By the door', kind: 'floor', rows: 1, columns: 1 });

/** A fake server holding one printer that changes as the requests say. */
function serve(
  user: Me,
  start: PrinterView,
  notifications: Notification[] = [],
  options: {
    clearFails?: boolean;
    waitingRunId?: string;
    openRuns?: PrintRun[];
    history?: PrintRun[];
    /** The answer of `GET /api/scheduler/decisions`; 404 without it. */
    decisions?: {
      mode: 'off' | 'on';
      decisions: Decision[];
    };
    /** The answer of `GET /api/scheduler/next`. */
    next?: NextDecision[];
    /** The answer of `GET /api/scheduler/decision-log`. */
    log?: unknown[];
  } = {},
) {
  let current = start;
  const fetch = fakeFetch((method, path, body, query) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/print-runs' && query.get('waiting') === 'true') {
      const runId = options.waitingRunId;
      return {
        status: 200,
        body:
          runId === undefined
            ? []
            : [printRun({ id: runId, printerId: current.id, state: 'ended', outcome: 'complete' })],
      };
    }
    if (path === '/api/print-runs' && query.get('open') === 'true') {
      return { status: 200, body: options.openRuns ?? [] };
    }
    if (path === '/api/print-runs') return { status: 200, body: options.history ?? [] };
    if (path === '/api/printers' && method === 'GET') return { status: 200, body: [current] };
    if (path === '/api/visit') return { status: 200, body: visitResponse() };
    if (path === '/api/places') return { status: 200, body: [place(), doorway] };
    if (path === '/api/notifications') return { status: 200, body: notifications };
    if (path === '/api/scheduler/mode' && options.decisions !== undefined) {
      return {
        status: 200,
        body: { mode: options.decisions.mode, changedAt: null, changedBy: null },
      };
    }
    if (path === '/api/scheduler/next')
      return { status: 200, body: { decisions: options.next ?? [] } };
    if (path === '/api/scheduler/decision-log') {
      return { status: 200, body: { entries: options.log ?? [] } };
    }
    if (path === '/api/scheduler/decisions' && options.decisions !== undefined) {
      return { status: 200, body: { at: null, ...options.decisions } };
    }
    if (path === `/api/printers/${current.id}/connection`) {
      return {
        status: 200,
        body: { adapter: 'moonraker', baseUrl: 'http://luna.local:7125', hasApiKey: true },
      };
    }
    if (method === 'PUT' && path === `/api/printers/${current.id}/mode`) {
      const mode = (body as { mode: PrinterView['mode'] }).mode;
      const leaving = current.mode === 'out_of_service' && mode !== 'out_of_service';
      current = {
        ...current,
        mode,
        needsCheck: leaving ? { reason: 'left_out_of_service' } : null,
      };
      return { status: 200, body: current };
    }
    if (path === '/api/printers/needs-check/clear') {
      current = { ...current, needsCheck: null };
      return { status: 200, body: [current] };
    }
    if (path === '/api/printers/plate-cleared') {
      if (options.clearFails === true) {
        return { status: 409, body: { error: 'Cannot clear the plate while a print is on it' } };
      }
      current = {
        ...current,
        state: 'idle',
        waitingSince: current.needsCheck === null ? null : current.waitingSince,
      };
      return { status: 200, body: { printers: [current], repeats: [] } };
    }
    if (method === 'PATCH' && path === `/api/printers/${current.id}`) {
      current = { ...current, ...(body as Partial<PrinterView>) };
      return { status: 200, body: current };
    }
    if (method === 'DELETE' && path === `/api/printers/${current.id}`) return { status: 204 };
    if (method === 'GET' && path === `/api/printers/${current.id}/archive-check`) {
      return { status: 200, body: { sharedLights: [] } };
    }
    if (method === 'POST' && path === `/api/printers/${current.id}/archive`) {
      return {
        status: 200,
        body: {
          id: current.id,
          name: current.name,
          modelName: null,
          imageId: null,
          archivedAt: '2026-10-31T10:00:00.000Z',
          archivedFrom: null,
          counts: { log: 0, bedMeasurements: 0, configVersions: 0 },
          sharedLightsStopped: [],
        },
      };
    }
    return { status: 404, body: { error: 'No such printer' } };
  });
  return fetch;
}

function renderPrinter(fetch: typeof globalThis.fetch, id = luna.id) {
  const history = createMemoryHistory({ initialEntries: [`/printers/${id}`] });
  render(<App fetch={fetch} clock={clock} history={history} />);
  return history;
}

describe('printer page', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('the head shows the first line of Klipper’s reason, the warning all of it', async () => {
    const reason = 'Shutdown due to webhooks request\nOnce the underlying issue is corrected';
    const stopped: PrinterView = {
      ...luna,
      state: 'error',
      snapshot: { ...luna.snapshot, klippy: 'shutdown', stateMessage: reason },
    };
    renderPrinter(serve(operator, stopped));
    const heading = await screen.findByRole('heading', { level: 1, name: luna.name });
    const head = heading.parentElement?.parentElement;
    await waitFor(() => expect(head).toHaveTextContent('(Shutdown due to webhooks request)'));
    expect(head).not.toHaveTextContent('Once the underlying issue');
  });

  it('changes the mode through the API and shows the new mode', async () => {
    const fetch = serve(operator, luna);
    renderPrinter(fetch);
    const user = userEvent.setup();

    const modes = await screen.findByRole('radiogroup', { name: 'Mode' });
    expect(within(modes).getByRole('radio', { name: 'Auto' })).toBeChecked();
    await user.click(within(modes).getByRole('radio', { name: 'Manual' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: `/api/printers/${luna.id}/mode`,
        body: { mode: 'manual' },
      }),
    );
    await waitFor(() => expect(within(modes).getByRole('radio', { name: 'Manual' })).toBeChecked());
  });

  it('says that leaving out of service needs a check, then takes the check', async () => {
    const fetch = serve(operator, { ...luna, mode: 'out_of_service' });
    renderPrinter(fetch);
    const user = userEvent.setup();

    const modes = await screen.findByRole('radiogroup', { name: 'Mode' });
    expect(screen.getByText(/needs a check before it runs again/)).toBeInTheDocument();
    await user.click(within(modes).getByRole('radio', { name: 'Auto' }));

    const check = await screen.findByRole('region', { name: 'Needs a check' });
    expect(check).toHaveTextContent('Back from out of service');
    await user.click(within(check).getByRole('button', { name: 'Checked, ready to run' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/printers/needs-check/clear',
        body: { ids: [luna.id] },
      }),
    );
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Needs a check' })).toBeNull());
  });

  it('puts the state and the place in the header, the print icons and the mode under it', async () => {
    renderPrinter(serve(operator, luna));
    const header = (await screen.findByRole('heading', { level: 1, name: 'Luna' })).closest(
      'header',
    );
    expect(header).toHaveTextContent('Idle');
    expect(header).toHaveTextContent('Cat tower · B2');
    expect(await screen.findByRole('radiogroup', { name: 'Mode' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Emergency stop' })).toBeInTheDocument();
  });

  it('says out of service in red at the top of the header, before the state', async () => {
    renderPrinter(serve(operator, { ...luna, mode: 'out_of_service' }));
    const header = (await screen.findByRole('heading', { level: 1, name: 'Luna' })).closest(
      'header',
    ) as HTMLElement;
    const marks = within(header)
      .getAllByText('Out of service')
      .filter((element) => element.closest('[role="radiogroup"]') === null);
    expect(marks).toHaveLength(1);
    const mark = marks[0] as HTMLElement;
    expect(mark.closest('.text-err')).not.toBeNull();
    const state = within(header).getByText('Idle');
    expect(mark.compareDocumentPosition(state) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('names only the place where it has a single cell', async () => {
    renderPrinter(
      serve(operator, {
        ...luna,
        place: { id: DOORWAY_ID, name: 'By the door', row: 0, column: 0 },
      }),
    );
    const heading = await screen.findByRole('heading', { level: 1, name: 'Luna' });
    await waitFor(() => expect(heading.closest('header')).toHaveTextContent('By the door'));
    expect(heading.closest('header')).not.toHaveTextContent('By the door ·');
  });

  it('leads with the current print: progress, end time, file and print time', async () => {
    const base = printing({ id: luna.id, name: luna.name, place: luna.place }, 72 * 60);
    renderPrinter(serve(operator, base));

    const print = await screen.findByRole('region', { name: 'Current print' });
    expect(print).toHaveTextContent('laser-mouse_x6.gcode');
    expect(print).toHaveTextContent('62%');
    expect(print).toHaveTextContent('00:55');
    expect(print).toHaveTextContent('1 h 12 min left');
    expect(print).toHaveTextContent('1 h 00 min of 2 h 12 min');
    expect(within(print).getByRole('progressbar')).toHaveAttribute('data-size', 'large');
    // The print comes before everything else on the page; the rest follows a moment later.
    const heaters = await screen.findByRole('region', { name: 'Heaters' });
    expect(print.compareDocumentPosition(heaters) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('lets the facts of the print narrow, so a long file name wraps on a phone', async () => {
    const base = printing({ id: luna.id, name: luna.name, place: luna.place }, 72 * 60);
    renderPrinter(serve(operator, base));

    const print = await screen.findByRole('region', { name: 'Current print' });
    // A fact in a wrapping row is as wide as its longest word unless it may shrink below it.
    for (const label of ['File', 'State', 'Print time']) {
      expect(within(print).getByText(label).parentElement).toHaveClass('min-w-0');
    }
  });

  it('breaks a long print name under the printer name, so it wraps on a phone', async () => {
    const base = printing({ id: luna.id, name: luna.name, place: luna.place }, 72 * 60);
    const name = 'cat-wand-handle_feather-clip_left_and_right_x12_v03';
    const run = printRun({ plate: { id: 'p', name, versionNumber: 1 } });
    renderPrinter(serve(operator, base, [], { openRuns: [run] }));

    const title = await screen.findByRole('heading', { level: 1, name: 'Luna' });
    const header = title.closest('header') as HTMLElement;
    const link = await within(header).findByRole('link', { name });
    // A name with no spaces is one word: without a break inside it, it widens the page.
    expect(within(link).getByText(name)).toHaveClass('wrap-anywhere');
  });

  it('shows the thumbnail the slicer drew beside the current print', async () => {
    const base = printing({ id: luna.id, name: luna.name, place: luna.place }, 72 * 60);
    base.snapshot.job.thumbnail = { modifiedS: 1794700000 };
    renderPrinter(serve(operator, base));

    const print = await screen.findByRole('region', { name: 'Current print' });
    const picture = within(print).getByRole('img', { name: 'Thumbnail of laser-mouse_x6.gcode' });
    expect(picture).toHaveAttribute(
      'src',
      `/api/printers/${luna.id}/gcode-files/thumbnail?path=laser-mouse_x6.gcode&v=1794700000`,
    );
  });

  it('shows no picture for a file without a thumbnail', async () => {
    const base = printing({ id: luna.id, name: luna.name, place: luna.place }, 72 * 60);
    base.snapshot.job.thumbnail = null;
    renderPrinter(serve(operator, base));
    const print = await screen.findByRole('region', { name: 'Current print' });
    expect(within(print).queryByRole('img')).toBeNull();
  });

  it('counts the current print with the time of its finished prints, and marks it', async () => {
    const base = printing(
      { id: luna.id, name: luna.name, place: luna.place, historyTotalS: 7500 },
      72 * 60,
    );
    renderPrinter(serve(operator, base));

    const print = await screen.findByRole('region', { name: 'Current print' });
    expect(print).toHaveTextContent('1 h 12 min left');
    expect(within(print).getByRole('button', { name: 'Time from finished prints' })).toBeVisible();
    expect(print).toHaveTextContent('1 h 00 min of 2 h 05 min');
  });

  it('names the current print by its plate; the file waits behind the button beside it', async () => {
    const base = printing({ id: luna.id, name: luna.name, place: luna.place }, 72 * 60);
    const user = userEvent.setup();
    renderPrinter(serve(operator, base, [], { openRuns: [printRun()] }));

    const print = await screen.findByRole('region', { name: 'Current print' });
    expect(await within(print).findByText('Laser mice')).toBeInTheDocument();
    expect(print).not.toHaveTextContent('laser-mouse_x6.gcode');
    await user.click(within(print).getByRole('button', { name: 'File of Laser mice' }));
    expect(await screen.findByRole('dialog', { name: 'File of Laser mice' })).toHaveTextContent(
      'laser-mouse_x6.gcode',
    );
  });

  it('the current print’s name leads to the part it makes', async () => {
    const base = printing({ id: luna.id, name: luna.name, place: luna.place }, 72 * 60);
    const line = {
      orderId: null,
      orderName: null,
      partId: 'mouse',
      partName: 'Laser mouse',
      count: 6,
    };
    renderPrinter(serve(operator, base, [], { openRuns: [printRun({ allocation: [line] })] }));
    const print = await screen.findByRole('region', { name: 'Current print' });
    expect(await within(print).findByRole('link', { name: 'Laser mice' })).toHaveAttribute(
      'href',
      '/parts/mouse',
    );
  });

  it('the current print of a plate without parts leads to the plate', async () => {
    const base = printing({ id: luna.id, name: luna.name, place: luna.place }, 72 * 60);
    renderPrinter(serve(operator, base, [], { openRuns: [printRun()] }));
    const print = await screen.findByRole('region', { name: 'Current print' });
    expect(await within(print).findByRole('link', { name: 'Laser mice' })).toHaveAttribute(
      'href',
      '/plates/plate-1',
    );
  });

  it('while a start runs, the header says its step and the plate, and the last print steps aside', async () => {
    const base = printing({ id: luna.id, name: luna.name, place: luna.place }, 0);
    const idle: PrinterView = {
      ...base,
      state: 'idle',
      endsAt: null,
      remainingS: null,
      snapshot: { ...base.snapshot, job: { ...base.snapshot.job, state: 'complete', progress: 1 } },
    };
    const start = printRun({
      state: 'waiting_for_power',
      plate: { id: 'p', name: 'Wand handles x4', versionNumber: 1 },
    });
    renderPrinter(serve(operator, idle, [], { openRuns: [start] }));

    const title = await screen.findByRole('heading', { level: 1, name: 'Luna' });
    const header = title.closest('header') as HTMLElement;
    expect(await within(header).findByText('Waiting for power')).toBeInTheDocument();
    expect(within(header).getByRole('link', { name: 'Wand handles x4' })).toHaveAttribute(
      'href',
      '/plates/p',
    );
    expect(await screen.findByRole('region', { name: 'Starting a print' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Last print' })).toBeNull();
  });

  it('says how far a print is past its estimate instead of an end time (review S8)', async () => {
    const base = printing({ id: luna.id, name: luna.name, place: luna.place }, 0);
    renderPrinter(
      serve(operator, {
        ...base,
        snapshot: {
          ...base.snapshot,
          job: { ...base.snapshot.job, progress: 1, printDurationS: 4800, estimatedTotalS: 3600 },
        },
      }),
    );
    const print = await screen.findByRole('region', { name: 'Current print' });
    expect(print).toHaveTextContent('Past estimate by 20 min');
    expect(print).not.toHaveTextContent('min left');
    expect(print).toHaveTextContent('1 h 20 min of 1 h 00 min');
    expect(within(print).getByRole('progressbar')).toHaveAttribute('data-overrun', 'true');
  });

  it('shows the last print and its result when nothing runs', async () => {
    const base = printing({ id: luna.id, name: luna.name, place: luna.place }, 0);
    renderPrinter(
      serve(operator, {
        ...base,
        state: 'idle',
        endsAt: null,
        remainingS: null,
        snapshot: {
          ...base.snapshot,
          job: { ...base.snapshot.job, state: 'complete', progress: 1 },
        },
      }),
    );
    const print = await screen.findByRole('region', { name: 'Last print' });
    expect(print).toHaveTextContent('Finished');
    expect(print).toHaveTextContent('laser-mouse_x6.gcode');
  });

  it('says so when the printer has not printed yet', async () => {
    renderPrinter(serve(operator, luna));
    expect(await screen.findByRole('region', { name: 'Last print' })).toHaveTextContent(
      'No print since the printer connected.',
    );
  });

  describe('the next print on the overview', () => {
    const decided = (decision: Partial<Decision>) => ({
      mode: 'on' as const,
      decisions: [schedulerDecision({ printerId: luna.id, ...decision })],
    });

    it('stands beside the last print with its queue and why, and Details opens the Print tab', async () => {
      const decision = decided({
        passedOver: [{ queue: { id: 'queue-manual', name: null, preset: 'manual' }, why: 'empty' }],
      });
      const history = renderPrinter(serve(operator, luna, [], { decisions: decision }));
      const next = await screen.findByRole('region', { name: 'Next print' });
      const last = screen.getByRole('region', { name: 'Last print' });
      expect(next.parentElement).toBe(last.parentElement);
      expect(next.parentElement).toHaveClass('desk:grid-cols-2');
      await waitFor(() => expect(next).toHaveTextContent('Laser mouse shells'));
      expect(next).toHaveTextContent('From Day: it ends at 03:25, the only plate that fits.');
      expect(next).toHaveTextContent('Manual: nothing to print');

      await userEvent.setup().click(within(next).getByRole('button', { name: 'Details' }));
      await waitFor(() => expect(history.location.search).toBe('?tab=print'));
      expect(screen.getByRole('tab', { name: 'Print' })).toHaveAttribute('aria-selected', 'true');
    });

    it('says why a free printer starts nothing, in Ukrainian too', async () => {
      activateLocale('uk');
      try {
        const nothing = decided({
          kind: 'nothing',
          outcome: 'none',
          start: null,
          nothing: { why: 'conditions', spool: null },
        });
        renderPrinter(serve(operator, luna, [], { decisions: nothing }));
        const next = await screen.findByRole('region', { name: 'Наступний друк' });
        expect(await within(next).findByRole('button', { name: 'Детальніше' })).toBeInTheDocument();
      } finally {
        activateLocale('en');
      }
    });

    it('says why the plate on the bed is there, and what the printer takes next (owner, 24 November)', async () => {
      const busy = printing({ id: luna.id, name: luna.name, place: luna.place, mode: 'auto' });
      const run = printRun({
        printerId: luna.id,
        state: 'printing',
        startedBy: null,
        createdAt: '2026-10-26T20:27:00.000Z',
      });
      const started = schedulerDecision({
        printerId: luna.id,
        start: schedulerStart({
          plateId: run.plate?.id ?? '',
          plateName: 'Laser mice',
          rule: 'planned_visit',
          endsAt: '2026-10-27T00:40:00.000Z',
          visitAt: '2026-10-27T00:45:00.000Z',
          withPrinters: [{ id: 'mittens', name: 'Mittens' }],
        }),
      });
      const log = [
        {
          id: 'log-1',
          at: '2026-10-26T20:27:00.000Z',
          scheduler: 'player',
          printerId: luna.id,
          printerName: 'Luna',
          kind: 'start',
          queueId: 'queue-day',
          rowId: 'row-mice',
          plateId: run.plate?.id ?? '',
          sentence: '',
          outcome: 'started',
          outcomeReason: null,
          decision: started,
          input: {},
        },
      ];
      renderPrinter(
        serve(operator, busy, [], {
          decisions: { mode: 'on', decisions: [] },
          openRuns: [run],
          log,
          // Luna prints: "next" is its first start in the forecast, after the visit clears it.
          next: [
            {
              ...schedulerDecision({ printerId: luna.id, outcome: 'suggested' }),
              clearedAt: '2026-10-26T23:30:00.000Z',
            },
          ],
        }),
      );
      const next = await screen.findByRole('region', { name: 'Next print' });
      expect(
        await within(next).findByText(
          'Took Laser mice from Day: it ends at 00:40 with Mittens, in the visit at 00:45.',
        ),
      ).toBeInTheDocument();
      expect(next).toHaveTextContent('Why this plate · 20:27');
      expect(next).toHaveTextContent('Laser mouse shells');
      expect(next).toHaveTextContent('Prints from 23:50, once it is cleared at 23:30.');
      expect(next).not.toHaveTextContent('if it were free now');
    });

    it('says what a printer that prints would start nothing on once it is cleared', async () => {
      const busy = printing({ id: luna.id, name: luna.name, place: luna.place, mode: 'auto' });
      renderPrinter(
        serve(operator, busy, [], {
          decisions: { mode: 'on', decisions: [] },
          next: [
            {
              ...schedulerDecision({
                printerId: luna.id,
                kind: 'nothing',
                outcome: 'suggested',
                start: null,
                nothing: { why: 'empty', spool: null },
              }),
              clearedAt: '2026-10-26T23:30:00.000Z',
            },
          ],
        }),
      );
      const next = await screen.findByRole('region', { name: 'Next print' });
      expect(
        await within(next).findByText(
          'Its queues hold nothing to print. That is once it is cleared at 23:30.',
        ),
      ).toBeInTheDocument();
    });

    it('an answer decided as if the printer were free now says so', async () => {
      const asIfFree = printing({
        id: luna.id,
        name: luna.name,
        place: luna.place,
        mode: 'auto',
      });
      renderPrinter(
        serve(operator, asIfFree, [], {
          decisions: { mode: 'on', decisions: [] },
          next: [
            {
              ...schedulerDecision({ printerId: luna.id, outcome: 'suggested' }),
              clearedAt: null,
            },
          ],
        }),
      );
      const next = await screen.findByRole('region', { name: 'Next print' });
      expect(
        await within(next).findByText(/That is if it were free now; it decides again/),
      ).toBeInTheDocument();
      expect(next).not.toHaveTextContent('Prints from');
    });

    it('says the scheduler decides once the printer is free while it has no decision', async () => {
      renderPrinter(serve(operator, luna, [], { decisions: { mode: 'on', decisions: [] } }));
      const next = await screen.findByRole('region', { name: 'Next print' });
      await waitFor(() =>
        expect(next).toHaveTextContent('The scheduler decides once the printer is free.'),
      );
      expect(within(next).queryByRole('button', { name: 'Details' })).toBeNull();
    });

    it('leaves the last print alone while the scheduler is off', async () => {
      renderPrinter(serve(operator, luna, [], { decisions: { mode: 'off', decisions: [] } }));
      await waitFor(() =>
        expect(screen.getByRole('region', { name: 'Last print' }).parentElement).not.toHaveClass(
          'desk:grid-cols-2',
        ),
      );
      expect(screen.queryByRole('region', { name: 'Next print' })).toBeNull();
    });

    it('says under the mode who starts the next print, auto starts off included', async () => {
      renderPrinter(serve(operator, luna, [], { decisions: { mode: 'off', decisions: [] } }));
      expect(
        await screen.findByText('Auto starts are off: a person starts the prints here'),
      ).toBeVisible();
    });

    it('says under the mode that the farm starts the next print by itself', async () => {
      renderPrinter(
        serve(operator, luna, [], {
          decisions: { mode: 'on', decisions: [] },
          next: [{ ...schedulerDecision({ printerId: luna.id }), clearedAt: null }],
        }),
      );
      expect(
        await screen.findByText('Auto: the farm starts the next print here by itself'),
      ).toBeVisible();
    });
  });

  it('shows the heaters, the recent events and a one-line camera stub', async () => {
    const base = printer({ id: luna.id, name: luna.name, place: luna.place });
    renderPrinter(
      serve(
        operator,
        {
          ...base,
          snapshot: {
            ...base.snapshot,
            heaters: [
              {
                id: 'heater_bed',
                kind: 'bed',
                temperature: 59.6,
                target: 60,
                power: 0.42,
                maxPower: 1,
              },
              {
                id: 'extruder',
                kind: 'extruder',
                temperature: 31,
                target: 0,
                power: 0,
                maxPower: 1,
              },
            ],
          },
        },
        [notification({ printerId: luna.id, printerName: 'Luna' })],
      ),
    );

    const heaters = await screen.findByRole('region', { name: 'Heaters' });
    expect(heaters).toHaveTextContent('Bed');
    expect(heaters).toHaveTextContent('59.6 °C');
    expect(heaters).toHaveTextContent('target 60 °C');
    expect(heaters).toHaveTextContent('power 42%');
    expect(heaters).toHaveTextContent('Nozzle');
    expect(heaters).toHaveTextContent('off');
    // A heater with a target is drawn in the heating colour, one without in grey, and the ring
    // around its icon is the power; there are no bars.
    const [bed, nozzle] = within(heaters).getAllByRole('listitem');
    expect(bed).toHaveAttribute('data-heating', 'true');
    expect(bed?.querySelector('[data-power]')).toHaveAttribute('data-power', '0.42');
    expect(nozzle).toHaveAttribute('data-heating', 'false');
    expect(nozzle?.querySelector('[data-power]')).toBeNull();
    expect(within(heaters).queryByRole('progressbar')).toBeNull();
    const events = screen.getByRole('region', { name: 'Recent events' });
    await waitFor(() => expect(events).toHaveTextContent('23:10'));
    // Without a camera only a quiet line, not a block of its own (owner's note on the camera).
    expect(screen.getByText('The printer lists no camera.')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Camera' })).toBeNull();
  });

  it('shows the spool on the overview', async () => {
    const spool = {
      id: '42',
      filamentId: null,
      material: 'PLA',
      colour: '',
      remainingG: 640,
      initialG: 1000,
      source: 'spoolman' as const,
      filamentName: null,
      vendor: null,
      multiColourHexes: null,
      multiColourKind: null,
      comment: null,
    };
    renderPrinter(serve(operator, { ...luna, spool }));
    const card = await screen.findByRole('region', { name: 'Filament' });
    expect(within(card).getByText('№42')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Change filament' })).toBeInTheDocument();
  });

  it('shows each filament sensor in words, and no section without one', async () => {
    const base = printer({ id: luna.id, name: luna.name, place: luna.place });
    renderPrinter(
      serve(operator, {
        ...base,
        snapshot: {
          ...base.snapshot,
          filamentSensors: [
            { name: 'runout', kind: 'switch' as const, enabled: true, filamentDetected: true },
            { name: 'spool_box', kind: 'switch' as const, enabled: true, filamentDetected: false },
            { name: 'encoder', kind: 'switch' as const, enabled: false, filamentDetected: false },
          ],
        },
      }),
    );
    const sensors = await screen.findByRole('region', { name: 'Filament sensors' });
    const rows = within(sensors).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      'runoutFilament present',
      'spool_boxNo filament',
      'encoderSensor off',
    ]);
  });

  it('leaves the filament sensors out when the printer has none', async () => {
    renderPrinter(serve(operator, luna));
    await screen.findByRole('region', { name: 'Heaters' });
    expect(screen.queryByRole('region', { name: /Filament sensor/ })).toBeNull();
  });

  it('names a single filament sensor in the singular, in Ukrainian too', async () => {
    activateLocale('uk');
    try {
      const base = printer({ id: luna.id, name: luna.name, place: luna.place });
      renderPrinter(
        serve(operator, {
          ...base,
          snapshot: {
            ...base.snapshot,
            filamentSensors: [
              { name: 'runout', kind: 'switch' as const, enabled: true, filamentDetected: false },
            ],
          },
        }),
      );
      const sensors = await screen.findByRole('region', { name: 'Датчик філаменту' });
      expect(sensors).toHaveTextContent('Немає філаменту');
    } finally {
      activateLocale('en');
    }
  });

  it('keeps the log, the host and the configuration files on a System tab a link opens', async () => {
    const history = renderPrinter(serve(manager, luna));
    const user = userEvent.setup();
    const overview = await screen.findByRole('tab', { name: 'Overview' });
    expect(overview).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByRole('region', { name: 'Heaters' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Printer log' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Host' })).toBeNull();

    await user.click(screen.getByRole('tab', { name: 'System' }));
    await waitFor(() => expect(history.location.search).toBe('?tab=system'));
    const panel = screen.getByRole('tabpanel', { name: 'System' });
    expect(await within(panel).findByRole('region', { name: 'Printer log' })).toBeInTheDocument();
    expect(within(panel).getByRole('region', { name: 'Host' })).toBeInTheDocument();
    expect(within(panel).getByRole('region', { name: 'Configuration files' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Heaters' })).toBeNull();

    await user.click(screen.getByRole('tab', { name: 'Overview' }));
    await waitFor(() => expect(history.location.search).toBe(''));
    expect(screen.getByRole('region', { name: 'Heaters' })).toBeInTheDocument();
  });

  it('opens the System tab from a link, in Ukrainian too', async () => {
    activateLocale('uk');
    try {
      const history = createMemoryHistory({
        initialEntries: [`/printers/${luna.id}?tab=system`],
      });
      render(<App fetch={serve(manager, luna)} clock={clock} history={history} />);
      const system = await screen.findByRole('tab', { name: 'Система' });
      expect(system).toHaveAttribute('aria-selected', 'true');
      expect(await screen.findByRole('region', { name: 'Журнал принтера' })).toBeInTheDocument();
    } finally {
      activateLocale('en');
    }
  });

  it('opens the history at the print its address names, and drops it with the tab', async () => {
    const history = createMemoryHistory({
      initialEntries: [`/printers/${luna.id}?tab=history&run=run-7`],
    });
    render(<App fetch={serve(operator, luna)} clock={clock} history={history} />);
    const tab = await screen.findByRole('tab', { name: 'History' });
    expect(tab).toHaveAttribute('aria-selected', 'true');
    expect(history.location.search).toContain('run=run-7');
    await userEvent.click(screen.getByRole('tab', { name: 'Files' }));
    await waitFor(() => expect(history.location.search).toBe('?tab=files'));
  });

  it('dims the printer and says how old it is while the event stream is down', async () => {
    const base = printing({ id: luna.id, name: luna.name, place: luna.place }, 72 * 60);
    renderInApp(<PrinterDetail printerId={luna.id} />, {
      clock,
      fetch: serve(operator, { ...base, needsCheck: { reason: 'print_cancelled' } }),
      live: { status: 'offline', lastMessageAt: new Date('2026-10-26T23:40:00Z') },
    });
    const job = await screen.findByRole('region', { name: 'Current print' });
    for (const region of [job, screen.getByRole('region', { name: 'Needs a check' })]) {
      const wrapper = region.closest('[data-stale]');
      expect(wrapper).toHaveAttribute('data-stale', 'true');
      expect(wrapper).toHaveTextContent('Last known at 23:40');
    }
    // The state in the header and the state of the print.
    for (const state of screen.getAllByText('Printing')) {
      expect(state.closest('[data-stale]')).toHaveAttribute('data-stale', 'true');
    }
  });

  it('shows the bed level on the System tab, only while the check is on', async () => {
    const on: PrinterView = {
      ...luna,
      bedLevel: { ...luna.bedLevel, enabled: true, availability: 'available' },
    };
    const user = userEvent.setup();
    const { unmount } = render(
      <App
        fetch={serve(viewer, on)}
        clock={clock}
        history={createMemoryHistory({ initialEntries: [`/printers/${luna.id}`] })}
      />,
    );
    await screen.findByRole('heading', { level: 1, name: 'Luna' });
    // Measured once in a long while, so it stays off the overview.
    expect(screen.queryByRole('region', { name: 'Bed level' })).toBeNull();
    await user.click(await screen.findByRole('tab', { name: 'System' }));
    const panel = screen.getByRole('tabpanel', { name: 'System' });
    expect(await within(panel).findByRole('region', { name: 'Bed level' })).toBeInTheDocument();
    unmount();
    const history = createMemoryHistory({ initialEntries: [`/printers/${luna.id}?tab=system`] });
    render(<App fetch={serve(viewer, luna)} clock={clock} history={history} />);
    await screen.findByRole('tabpanel', { name: 'System' });
    expect(screen.queryByRole('region', { name: 'Bed level' })).toBeNull();
  });

  it('keeps the prints from the manager on a History tab a link opens', async () => {
    const finished = printRun({ state: 'ended', outcome: 'complete' });
    const history = renderPrinter(serve(operator, luna, [], { history: [finished] }));
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'Luna' });
    expect(screen.queryByRole('region', { name: 'Prints from the manager' })).toBeNull();

    await user.click(await screen.findByRole('tab', { name: 'History' }));
    await waitFor(() => expect(history.location.search).toBe('?tab=history'));
    const panel = screen.getByRole('tabpanel', { name: 'History' });
    const prints = await within(panel).findByRole('region', { name: 'Prints from the manager' });
    expect(prints).toHaveTextContent('Laser mice, version 2');
  });

  it('the Print button opens the Print tab with the plate choice inline', async () => {
    const starter = me({ permissions: [...operator.permissions, 'prints.start'] });
    const history = renderPrinter(serve(starter, luna));
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'Luna' });
    const tabs = (await screen.findAllByRole('tab')).map((tab) => tab.textContent);
    expect(tabs.slice(0, 4)).toEqual(['Overview', 'Print', 'Queues', 'History']);

    await user.click(screen.getByRole('button', { name: 'Print' }));
    await waitFor(() => expect(history.location.search).toBe('?tab=print'));
    expect(screen.getByRole('tab', { name: 'Print' })).toHaveAttribute('aria-selected', 'true');
    const panel = screen.getByRole('tabpanel', { name: 'Print' });
    expect(
      await within(panel).findByRole('region', { name: 'Choose a plate yourself' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens the Print tab from a link, in Ukrainian too', async () => {
    activateLocale('uk');
    try {
      const history = createMemoryHistory({ initialEntries: [`/printers/${luna.id}?tab=print`] });
      render(<App fetch={serve(operator, luna)} clock={clock} history={history} />);
      const tab = await screen.findByRole('tab', { name: 'Друк' });
      expect(tab).toHaveAttribute('aria-selected', 'true');
    } finally {
      activateLocale('en');
    }
  });

  describe('a print in the History tab', () => {
    const finished = printRun({
      state: 'ended',
      outcome: 'complete',
      reachedAt: { uploading: '2026-10-26T22:40:00.000Z', printing: '2026-10-26T22:42:00.000Z' },
    });
    const once = printRun({
      id: 'run-2',
      versionId: null,
      plate: null,
      path: 'calibration-cube.gcode',
      state: 'ended',
      outcome: 'error',
    });

    function openHistory(user: Me) {
      const history = createMemoryHistory({
        initialEntries: [`/printers/${luna.id}?tab=history`],
      });
      render(
        <App
          fetch={serve(user, luna, [], { history: [finished, once] })}
          clock={clock}
          history={history}
        />,
      );
    }

    it('shows the plate’s picture, and an empty frame for a print with no plate', async () => {
      openHistory(operator);
      const prints = await screen.findByRole('region', { name: 'Prints from the manager' });
      const [plate, file] = await within(prints).findAllByRole('listitem');
      expect(plate?.querySelector('img')?.getAttribute('src')).toBe(
        '/api/plate-versions/version-1/files/thumbnail',
      );
      expect(file?.querySelector('img')).toBeNull();
      expect(within(prints).queryByRole('button', { name: /^Repeat/ })).toBeNull();
    });

    it('Repeat opens the start dialog with that plate, only for a print with one', async () => {
      const starter = me({ permissions: [...operator.permissions, 'prints.start'] });
      openHistory(starter);
      const user = userEvent.setup();
      const prints = await screen.findByRole('region', { name: 'Prints from the manager' });
      const repeats = await within(prints).findAllByRole('button', { name: /^Repeat/ });
      expect(repeats).toHaveLength(1);
      await user.click(repeats[0] as HTMLElement);
      expect(
        await screen.findByRole('heading', { name: 'Print Laser mice on Luna' }),
      ).toBeInTheDocument();
    });
  });

  it('shows a viewer the printer without controls or the address', async () => {
    const fetch = serve(viewer, { ...luna, needsCheck: { reason: 'print_cancelled' } });
    renderPrinter(fetch);

    expect(await screen.findByRole('heading', { level: 1, name: 'Luna' })).toBeInTheDocument();
    expect(await screen.findByRole('region', { name: 'Needs a check' })).toHaveTextContent(
      'Print cancelled',
    );
    expect(screen.queryByRole('radiogroup', { name: 'Mode' })).toBeNull();
    expect(screen.getByText('Auto')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Checked/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(screen.queryByText('http://luna.local:7125')).toBeNull();
    expect(fetch.calls.some((call) => call.path.endsWith('/connection'))).toBe(false);
  });

  it('leads a manager to the printer settings instead of showing setup here (review C4)', async () => {
    const fetch = serve(manager, luna);
    renderPrinter(fetch);

    const settings = await screen.findByRole('link', { name: 'Printer settings' });
    expect(settings).toHaveAttribute('href', `/printers/${luna.id}/settings?from=printer`);
    // A finger-sized target on a phone.
    expect(settings).toHaveClass('min-h-11');
    expect(screen.queryByRole('region', { name: 'Connection' })).toBeNull();
    expect(screen.queryByText('What it can do')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(fetch.calls.some((call) => call.path.endsWith('/connection'))).toBe(false);
  });

  it('offers the printer settings only to a manager', async () => {
    renderPrinter(serve(operator, luna));
    await screen.findByRole('radiogroup', { name: 'Mode' });
    expect(screen.queryByRole('link', { name: 'Printer settings' })).toBeNull();
  });

  it('leads a person who may only archive to the printer settings', async () => {
    const archivist = me({
      roles: ['archivist'],
      permissions: ['printers.archive', 'printers.operate', 'printers.view'],
    });
    renderPrinter(serve(archivist, luna));

    const link = await screen.findByRole('link', { name: 'Printer settings' });
    expect(link).toHaveAttribute('href', `/printers/${luna.id}/settings?from=printer`);
    expect(screen.queryByRole('button', { name: 'Archive printer…' })).toBeNull();
  });

  it('has no archive button in the header', async () => {
    const archiver = me({
      ...manager,
      permissions: [...manager.permissions, 'printers.archive'],
    });
    renderPrinter(serve(archiver, luna));
    await screen.findByRole('link', { name: 'Printer settings' });
    expect(screen.queryByRole('button', { name: 'Archive printer…' })).toBeNull();
  });

  it('tells a user without printers.view that they have no access', async () => {
    const fetch = serve(me({ roles: ['cat-sitter'], permissions: ['notifications.view'] }), luna);
    renderPrinter(fetch);
    expect(await screen.findByText('You do not have access to printers.')).toBeInTheDocument();
    expect(fetch.calls.some((call) => call.path === '/api/printers')).toBe(false);
  });

  it('says so when there is no such printer', async () => {
    renderPrinter(serve(operator, luna), '00000000-0000-4000-8000-000000000099');
    expect(await screen.findByText('There is no such printer.')).toBeInTheDocument();
  });
  describe('a plate to clear', () => {
    const finished = {
      ...luna,
      state: 'awaiting_clear' as const,
      waitingSince: '2026-10-26T23:30:00.000Z',
    };

    it('offers Cleared once the print is done and clears the plate through the API', async () => {
      const fetch = serve(operator, finished);
      renderPrinter(fetch);
      const user = userEvent.setup();

      const plate = await screen.findByRole('region', { name: 'Plate to clear' });
      await pressWhenEnabled(user, within(plate).getByRole('button', { name: 'Cleared' }));

      await waitFor(() =>
        expect(fetch.calls).toContainEqual({
          method: 'POST',
          path: '/api/printers/plate-cleared',
          body: { printers: [{ id: luna.id }] },
        }),
      );
      await waitFor(() =>
        expect(screen.queryByRole('region', { name: 'Plate to clear' })).toBeNull(),
      );
    });

    it('names the run waiting on the plate, so a plate that changed meanwhile stays', async () => {
      const runId = '00000000-0000-4000-8000-0000000000a7';
      const fetch = serve(operator, finished, [], { waitingRunId: runId });
      renderPrinter(fetch);
      const user = userEvent.setup();

      const plate = await screen.findByRole('region', { name: 'Plate to clear' });
      await waitFor(() =>
        expect(fetch.calls.some((call) => call.path === '/api/print-runs')).toBe(true),
      );
      // The answer reaches the page a moment after the request.
      await new Promise((resolve) => setTimeout(resolve, 50));
      await pressWhenEnabled(user, within(plate).getByRole('button', { name: 'Cleared' }));

      await waitFor(() =>
        expect(fetch.calls).toContainEqual({
          method: 'POST',
          path: '/api/printers/plate-cleared',
          body: { printers: [{ id: luna.id, runId }] },
        }),
      );
    });

    it('offers no Cleared while the printer has no plate to clear', async () => {
      renderPrinter(serve(operator, printing({ id: luna.id, name: luna.name, place: luna.place })));
      await screen.findByRole('heading', { level: 1, name: 'Luna' });
      expect(screen.queryByRole('region', { name: 'Plate to clear' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Cleared' })).toBeNull();
    });

    it('shows a viewer the plate to clear without the button', async () => {
      renderPrinter(serve(viewer, finished));
      expect(await screen.findByRole('region', { name: 'Plate to clear' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Cleared' })).toBeNull();
    });

    it('puts the check before the plate when the printer waits for both', async () => {
      renderPrinter(serve(operator, { ...finished, needsCheck: { reason: 'print_cancelled' } }));
      const plate = await screen.findByRole('region', { name: 'Plate to clear' });
      const check = screen.getByRole('region', { name: 'Needs a check' });
      expect(check.compareDocumentPosition(plate) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(within(plate).getByRole('button', { name: 'Cleared' })).toBeInTheDocument();
    });

    it('says so when the server does not take it', async () => {
      renderPrinter(serve(operator, finished, [], { clearFails: true }));
      const user = userEvent.setup();
      const plate = await screen.findByRole('region', { name: 'Plate to clear' });
      await pressWhenEnabled(user, within(plate).getByRole('button', { name: 'Cleared' }));
      expect(await within(plate).findByRole('alert')).toHaveTextContent(
        'Could not mark the plate as cleared. Try again.',
      );
      expect(within(plate).getByRole('button', { name: 'Cleared' })).toBeInTheDocument();
    });

    it('says Cleared in Ukrainian', async () => {
      activateLocale('uk');
      renderPrinter(serve(operator, finished));
      expect(await screen.findByRole('button', { name: 'Знято' })).toBeInTheDocument();
    });
  });
});

interface Frame {
  head: string;
  tabs: boolean;
}

/** Notes what the first commit put on the page; a later render of the page does not run it. */
function FirstFrame({ frames, children }: { frames: Frame[]; children: ReactNode }) {
  useLayoutEffect(() => {
    frames.push({
      head: screen.queryByRole('heading', { level: 1 })?.closest('header')?.textContent ?? '',
      tabs: screen.queryByRole('tablist') !== null,
    });
  }, [frames]);
  return children;
}

describe('printer page: the first frame', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('draws the head with the state first, the rest in a later frame', async () => {
    // Luna prints laser mice; the page opens from a tap on her tile, the farm already loaded.
    const busy = printing({ id: luna.id, name: luna.name, place: luna.place }, 72 * 60);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(ME_KEY, manager);
    queryClient.setQueryData(PRINTERS_KEY, [busy]);
    const frames: Frame[] = [];
    renderInApp(
      <FirstFrame frames={frames}>
        <PrinterDetail printerId={luna.id} />
      </FirstFrame>,
      { clock, fetch: serve(manager, busy), queryClient },
    );
    expect(await screen.findByRole('tablist')).toBeInTheDocument();
    expect(frames).toHaveLength(1);
    expect(frames[0]?.tabs).toBe(false);
    expect(frames[0]?.head).toContain(luna.name);
    expect(frames[0]?.head).toContain('Printing');
  });
});

describe('printer page: other printers', () => {
  const WINDOW_RACK = '00000000-0000-4000-8000-0000000000c2';
  const catTower = place({ rows: 2, columns: 2 });
  const windowRack = place({ id: WINDOW_RACK, name: 'Window rack', rows: 1, columns: 2, sort: 1 });
  const inRack = (column: number) => ({ id: WINDOW_RACK, name: 'Window rack', row: 0, column });
  const cat = (
    id: number,
    name: string,
    where: PrinterView['place'],
    tags: string[] = [],
  ): PrinterView =>
    printer({ id: `00000000-0000-4000-8000-00000000003${id}`, name, place: where, tags });
  const mittens = cat(1, 'Mittens', cell(0, 0));
  const whiskers = cat(2, 'Whiskers', cell(0, 1), ['tall']);
  const fluffy = cat(3, 'Fluffy', cell(1, 0));
  const tigger = cat(4, 'Tigger', inRack(0), ['tall']);
  const snowball = cat(5, 'Snowball', inRack(1));
  const socks = cat(6, 'Socks', null);
  const farm = [socks, snowball, tigger, fluffy, whiskers, mittens];

  function serveFarm(printers: PrinterView[] = farm) {
    return fakeFetch((method, path) => {
      if (path === '/api/auth/me') return { status: 200, body: operator };
      if (path === '/api/printers' && method === 'GET') return { status: 200, body: printers };
      if (path === '/api/visit') return { status: 200, body: visitResponse() };
      if (path === '/api/places') return { status: 200, body: [catTower, windowRack] };
      return { status: 404, body: { error: 'Not found' } };
    });
  }

  function open(path: string, printers?: PrinterView[]) {
    const history = createMemoryHistory({ initialEntries: ['/settings', path], initialIndex: 1 });
    render(<App fetch={serveFarm(printers)} clock={clock} history={history} />);
    return history;
  }

  const link = (name: string) => screen.findByRole('link', { name });

  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('previous and next name the neighbours and open their pages', async () => {
    const history = open(`/printers/${whiskers.id}`);
    expect(await link('Previous printer: Mittens')).toHaveTextContent('Mittens');
    await userEvent.setup().click(await link('Next printer: Fluffy'));
    await waitFor(() => expect(history.location.pathname).toBe(`/printers/${fluffy.id}`));
    expect(await screen.findByRole('heading', { name: 'Fluffy' })).toBeInTheDocument();
  });

  it('the list wraps at both ends', async () => {
    open(`/printers/${socks.id}`);
    expect(await link('Next printer: Mittens')).toBeInTheDocument();
    cleanup();
    open(`/printers/${mittens.id}`);
    expect(await link('Previous printer: Socks')).toBeInTheDocument();
  });

  it('the tag narrows the neighbours', async () => {
    const history = open(`/printers/${whiskers.id}?tag=tall`);
    expect(await link('Previous printer: Tigger')).toBeInTheDocument();
    await userEvent.setup().click(await link('Next printer: Tigger'));
    await waitFor(() => expect(history.location.pathname).toBe(`/printers/${tigger.id}`));
    expect(history.location.search).toBe('?tag=tall');
  });

  it('a printer outside the tag keeps its place among the tagged ones', async () => {
    open(`/printers/${mittens.id}?tag=tall`);
    expect(await link('Previous printer: Tigger')).toBeInTheDocument();
    expect(await link('Next printer: Whiskers')).toBeInTheDocument();
  });

  it('the open tab stays open on the next printer', async () => {
    const history = open(`/printers/${whiskers.id}?tab=system`);
    await userEvent.setup().click(await link('Next printer: Fluffy'));
    await waitFor(() => expect(history.location.pathname).toBe(`/printers/${fluffy.id}`));
    expect(history.location.search).toBe('?tab=system');
  });

  it('changing the tab keeps the tag', async () => {
    const history = open(`/printers/${whiskers.id}?tag=tall`);
    await userEvent.setup().click(await screen.findByRole('tab', { name: 'System' }));
    await waitFor(() => expect(history.location.search).toContain('tab=system'));
    expect(history.location.search).toContain('tag=tall');
  });

  it('moving replaces the address', async () => {
    const history = open(`/printers/${whiskers.id}`);
    await userEvent.setup().click(await link('Next printer: Fluffy'));
    await waitFor(() => expect(history.location.pathname).toBe(`/printers/${fluffy.id}`));
    history.back();
    await waitFor(() => expect(history.location.pathname).toBe('/settings'));
  });

  it('a farm of one printer shows no previous or next', async () => {
    open(`/printers/${whiskers.id}`, [whiskers]);
    await screen.findByRole('heading', { name: 'Whiskers' });
    expect(screen.queryByRole('link', { name: /Previous printer/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /Next printer/ })).toBeNull();
  });

  it('"Back to the farm" keeps the tag', async () => {
    const history = open(`/printers/${whiskers.id}?tag=tall`);
    await screen.findByRole('heading', { name: 'Whiskers' });
    await userEvent.setup().click(await link('Back to the farm'));
    await waitFor(() => expect(history.location.pathname).toBe('/'));
    expect(history.location.search).toBe('?tag=tall');
  });

  it('shows arrows with the names as labels on a phone', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }));
    open(`/printers/${whiskers.id}`);
    expect(await link('Next printer: Fluffy')).toHaveTextContent('');
    expect(await link('Previous printer: Mittens')).toHaveTextContent('');
  });

  it('reads in Ukrainian', async () => {
    activateLocale('uk');
    try {
      open(`/printers/${whiskers.id}`);
      expect(await link('Наступний принтер: Fluffy')).toBeInTheDocument();
    } finally {
      activateLocale('en');
    }
  });
});
