import { FakeClock } from '@plastic-barrel/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeFetch, me, PRODUCTION_VIEWS, TEST_NOW } from '../../../test/fixtures.ts';
import { renderInApp } from '../../../test/render.tsx';
import type { Queue, QueueRow } from '../queries.ts';
import { PrintSchedule } from './PrintSchedule.tsx';

const clock = new FakeClock(TEST_NOW);
const CAT_ROOM = '00000000-0000-4000-8000-0000000000a1';
const POST = '00000000-0000-4000-8000-0000000000e1';
const HANDLE = '00000000-0000-4000-8000-0000000000e2';
const CLIP = '00000000-0000-4000-8000-0000000000e3';

function row(id: string, queueId: string, group: number, partId: string): QueueRow {
  return {
    id,
    queueId,
    orderId: null,
    group,
    position: 0,
    plateIds: [],
    targets: { [partId]: 48 },
    rules: {},
    progress: { [partId]: { target: 48, made: 0, printing: 0, left: 48 } },
    done: false,
  };
}

function queue(id: string, preset: Queue['preset'], position: number, rows: QueueRow[]): Queue {
  return {
    id,
    owner: { kind: 'location', id: CAT_ROOM },
    preset,
    name: null,
    position,
    conditions: {
      type: 'group',
      op: 'and',
      not: false,
      children: [{ type: preset === 'night' ? 'away' : 'here', not: false }],
    },
    colour: 'series-2',
    schedulerId: 'player',
    rows,
  };
}

const QUEUES = [
  queue('day', 'day', 1, [row('clips', 'day', 1, CLIP)]),
  queue('night', 'night', 2, [row('post', 'night', 1, POST), row('wand', 'night', 2, HANDLE)]),
];

const start = (
  printerId: string,
  queueId: string,
  rowId: string,
  plateName: string,
  printAt: string,
  endsAt: string,
) => ({
  printerId,
  queueId,
  rowId,
  plateId: `${rowId}-plate`,
  plateName,
  printAt,
  endsAt,
  readyAt: endsAt,
  clearedAt: '2026-10-27T08:01:30.000Z',
});

const BARS = {
  now: TEST_NOW.toISOString(),
  from: '2026-10-26T00:00:00.000Z',
  until: '2026-11-26T00:00:00.000Z',
  zone: 'UTC',
  printers: [
    { id: 'whiskers', name: 'Whiskers', mode: 'auto' },
    { id: 'mittens', name: 'Mittens', mode: 'auto' },
    { id: 'tom', name: 'Tom', mode: 'manual' },
  ],
  starts: [
    start(
      'whiskers',
      'night',
      'wand',
      'Wand handles x24',
      '2026-10-27T00:00:00.000Z',
      '2026-10-27T10:10:00.000Z',
    ),
    start(
      'mittens',
      'night',
      'post',
      'Scratching post base',
      '2026-10-27T00:00:00.000Z',
      '2026-10-27T13:50:00.000Z',
    ),
    start(
      'tom',
      'day',
      'clips',
      'Feather clips x24',
      '2026-10-27T08:00:00.000Z',
      '2026-10-27T09:45:00.000Z',
    ),
  ],
  visits: [
    { at: '2026-10-27T08:00:00.000Z', printerIds: ['whiskers'] },
    { at: '2026-10-27T10:20:00.000Z', printerIds: ['whiskers', 'tom'] },
  ],
  runs: [
    {
      printerId: 'whiskers',
      runId: 'run-1',
      plateName: 'Wand handles x10',
      rowId: null,
      startedAt: '2026-10-26T19:30:00.000Z',
      pauses: [
        { from: '2026-10-26T20:10:00.000Z', to: '2026-10-26T20:30:00.000Z', cause: 'runout' },
      ],
      endsAt: '2026-10-26T23:50:00.000Z',
      ended: false,
      settledAt: null,
      clearedAt: '2026-10-27T08:20:00.000Z',
    },
  ],
  presence: [{ from: '2026-10-27T08:00:00.000Z', to: '2026-10-27T18:00:00.000Z' }],
  blocks: [],
  measurements: [] as Array<{ printerId: string; from: string; to: string; forced: boolean }>,
  queues: QUEUES,
};

/** The tolerances the time bars were asked to preview, in the order they were asked. */
const previews: string[] = [];

function serve(permissions: string[], bars: typeof BARS = BARS) {
  let tolerance = 45;
  return fakeFetch((method, path, body, query) => {
    if (path === '/api/auth/me') return { status: 200, body: me({ permissions }) };
    if (path === '/api/settings' || (path === '/api/settings/farm' && method === 'PUT')) {
      if (method === 'PUT') tolerance = (body as { visitToleranceMin: number }).visitToleranceMin;
      const values = { language: 'en', timeZone: 'UTC', visitToleranceMin: tolerance };
      return { status: 200, body: { farm: values, mine: {}, effective: values } };
    }
    // A preview with another tolerance plays one visit at 09:00 instead.
    if (path === `/api/locations/${CAT_ROOM}/time-bars` && query.has('toleranceMin')) {
      previews.push(query.get('toleranceMin') ?? '');
      return {
        status: 200,
        body: { ...bars, visits: [{ at: '2026-10-27T09:00:00.000Z', printerIds: ['whiskers'] }] },
      };
    }
    if (path === '/api/locations') {
      return {
        status: 200,
        body: [
          {
            id: CAT_ROOM,
            name: 'Cat room',
            timeZone: null,
            isDefault: true,
            sort: 0,
            lastVisitAt: null,
            powerSourceId: null,
          },
        ],
      };
    }
    if (path === `/api/locations/${CAT_ROOM}/queues`) return { status: 200, body: QUEUES };
    if (path === `/api/locations/${CAT_ROOM}/time-bars`) return { status: 200, body: bars };
    if (path === '/api/parts') {
      return {
        status: 200,
        body: [
          { id: POST, name: 'Scratching post base', archived: false, imageId: null, roles: [] },
          { id: HANDLE, name: 'Wand handle', archived: false, imageId: null, roles: [] },
          { id: CLIP, name: 'Feather clip', archived: false, imageId: null, roles: [] },
        ],
      };
    }
    if (method === 'GET') return { status: 200, body: [] };
    return { status: 200, body: {} };
  });
}

const ROWS = ['printers.view', ...PRODUCTION_VIEWS, 'queues.rows'];

afterEach(() => {
  previews.length = 0;
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('the print schedule', () => {
  it('opens at Day, shows the week for Week and remembers the choice', async () => {
    const user = userEvent.setup();
    renderInApp(<PrintSchedule />, { clock, fetch: serve(ROWS) });
    expect(await screen.findByRole('heading', { level: 1, name: 'Print schedule' })).toBeVisible();
    await screen.findByRole('region', { name: 'Time bars' });
    expect(screen.getByRole('radio', { name: 'Day' })).toBeChecked();
    expect(screen.queryByRole('radio', { name: 'List' })).toBeNull();
    await user.click(screen.getByRole('radio', { name: 'Week' }));
    const bars = await screen.findByRole('region', { name: 'Time bars' });
    expect(within(bars).getByText('Whiskers')).toBeInTheDocument();
    expect(within(bars).getByText('by hand')).toBeInTheDocument();
    expect(
      within(bars).getByRole('img', { name: /Printing: Wand handles x10/ }),
    ).toBeInTheDocument();
    expect(localStorage.getItem('pb.queues.show')).toBe('week');
    // At the start of today there is nothing earlier.
    expect(within(bars).getByRole('button', { name: 'Earlier' })).toBeDisabled();
  });

  it('a paused and resumed print is one bar that names its pause', async () => {
    const user = userEvent.setup();
    renderInApp(<PrintSchedule />, { clock, fetch: serve(ROWS) });
    await screen.findByRole('region', { name: 'Time bars' });
    await user.click(screen.getByRole('radio', { name: 'Week' }));
    const bars = await screen.findByRole('region', { name: 'Time bars' });
    expect(
      within(bars).getByRole('img', {
        name: /^Printing: Wand handles x10, .*, paused \d+:10–\d+:30: filament ran out$/,
      }),
    ).toBeInTheDocument();
  });

  it('a print with no end known says so instead of ending now', async () => {
    const [run] = BARS.runs;
    if (run === undefined) throw new Error('no run');
    const bars = { ...BARS, runs: [{ ...run, pauses: [], endsAt: null, clearedAt: null }] };
    renderInApp(<PrintSchedule />, {
      clock,
      fetch: serve(ROWS, bars as unknown as typeof BARS),
    });
    expect(
      await screen.findByRole('img', {
        name: 'Printing: Wand handles x10, since 19:30, end unknown',
      }),
    ).toBeInTheDocument();
    expect(screen.getByText('end unknown')).toBeInTheDocument();
  });

  it('a device that showed the list on the old Queues page opens at Day', async () => {
    localStorage.setItem('pb.queues.show', 'list');
    renderInApp(<PrintSchedule />, { clock, fetch: serve(ROWS) });
    await screen.findByRole('region', { name: 'Time bars' });
    expect(screen.getByRole('radio', { name: 'Day' })).toBeChecked();
  });

  it('the visits above the bars are the visits the forecast plays', async () => {
    localStorage.setItem('pb.queues.show', 'week');
    renderInApp(<PrintSchedule />, { clock, fetch: serve(ROWS) });
    const bars = await screen.findByRole('region', { name: 'Time bars' });
    // The 08:00 visit clears Whiskers's wand handles from the night; at 10:20 one visit clears
    // Whiskers and Tom. A printer's own clear time in the walk is not a visit of its own.
    expect(within(bars).getByTitle('Visit 08:00')).toBeInTheDocument();
    expect(within(bars).getByTitle('Visit 10:20')).toBeInTheDocument();
    expect(within(bars).queryByTitle('Visit 08:01')).toBeNull();
  });

  it('a bed measurement the player will run is drawn on its printer, with its time', async () => {
    localStorage.setItem('pb.queues.show', 'week');
    // Mittens's measurement is forced, so it goes first whatever it costs.
    const fetch = serve(ROWS, {
      ...BARS,
      measurements: [
        {
          printerId: 'mittens',
          from: '2026-10-27T14:00:00.000Z',
          to: '2026-10-27T14:45:00.000Z',
          forced: true,
        },
      ],
    });
    renderInApp(<PrintSchedule />, { clock, fetch });
    const bars = await screen.findByRole('region', { name: 'Time bars' });
    const measurement = await within(bars).findByRole('img', {
      name: 'Forced bed measurement, 14:00–14:45',
    });
    // Black and yellow stripes, like the tape around a repair zone; the legend shows the same.
    expect(measurement).toHaveClass('caution-tape');
    const legend = screen.getByText('bed measurement');
    expect(legend.querySelector('.caution-tape')).not.toBeNull();
  });

  it('a tolerance changed on the bars plays the visits with it, and Save keeps it for the farm', async () => {
    localStorage.setItem('pb.queues.show', 'week');
    const user = userEvent.setup();
    const fetch = serve([...ROWS, 'settings.manage']);
    renderInApp(<PrintSchedule />, { clock, fetch });
    const bars = await screen.findByRole('region', { name: 'Time bars' });
    expect(within(bars).getByRole('textbox', { name: 'Visit tolerance (minutes)' })).toHaveValue(
      '45',
    );
    await user.click(within(bars).getByRole('button', { name: 'A minute less' }));
    expect(await within(bars).findByTitle('Visit 09:00')).toBeInTheDocument();
    expect(
      within(bars).getByText(
        'The bars show visits with a 44 min tolerance. The farm plans with 45 min.',
      ),
    ).toBeInTheDocument();
    await user.click(within(bars).getByRole('button', { name: 'Save 44 min for the farm' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { visitToleranceMin: 44 },
      }),
    );
    await waitFor(() => expect(within(bars).queryByText(/The bars show visits with/)).toBeNull());
    expect(within(bars).getByRole('textbox', { name: 'Visit tolerance (minutes)' })).toHaveValue(
      '44',
    );
  });

  it('stepping the tolerance five minutes down asks for one preview, once the person stops', async () => {
    localStorage.setItem('pb.queues.show', 'week');
    const user = userEvent.setup();
    renderInApp(<PrintSchedule />, { clock, fetch: serve(ROWS) });
    const bars = await screen.findByRole('region', { name: 'Time bars' });
    for (let step = 0; step < 5; step++) {
      await user.click(within(bars).getByRole('button', { name: 'A minute less' }));
    }
    expect(within(bars).getByRole('textbox', { name: 'Visit tolerance (minutes)' })).toHaveValue(
      '40',
    );
    expect(await within(bars).findByTitle('Visit 09:00')).toBeInTheDocument();
    expect(previews).toEqual(['40']);
  });

  it('a person who cannot change settings previews a tolerance and goes back, with no Save', async () => {
    localStorage.setItem('pb.queues.show', 'week');
    const user = userEvent.setup();
    renderInApp(<PrintSchedule />, { clock, fetch: serve(ROWS) });
    const bars = await screen.findByRole('region', { name: 'Time bars' });
    await user.click(within(bars).getByRole('button', { name: 'A minute more' }));
    expect(
      await within(bars).findByText('A person who manages the settings can save it.'),
    ).toBeInTheDocument();
    expect(within(bars).queryByRole('button', { name: /^Save/ })).toBeNull();
    await user.click(within(bars).getByRole('button', { name: 'Back to 45 min' }));
    expect(within(bars).getByRole('textbox', { name: 'Visit tolerance (minutes)' })).toHaveValue(
      '45',
    );
    expect(within(bars).getByTitle('Visit 10:20')).toBeInTheDocument();
  });

  it('Raise priority in a plate’s sheet moves Wand handle in front of Scratching post base, and Undo puts it back', async () => {
    localStorage.setItem('pb.queues.show', 'week');
    const user = userEvent.setup();
    const fetch = serve(ROWS);
    renderInApp(<PrintSchedule />, { clock, fetch });
    await user.click(await screen.findByRole('button', { name: /^Wand handles x24, Night/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Wand handles x24' });
    expect(within(sheet).getByText(/Whiskers · .* cleared at 08:01/)).toBeInTheDocument();
    expect(
      within(sheet).getByText(
        'Raise priority: the row goes in front of «Scratching post base» in Night.',
      ),
    ).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: 'Lower priority' })).toBeDisabled();
    await user.click(within(sheet).getByRole('button', { name: 'Raise priority' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/queue-rows/wand/place',
        body: { group: { newAt: 1 } },
      }),
    );
    const status = await screen.findByText('«Wand handle» moved in Night.');
    await user.click(
      within(status.parentElement as HTMLElement).getByRole('button', { name: 'Undo' }),
    );
    await waitFor(() =>
      expect(fetch.calls.filter((call) => call.method === 'PUT')).toHaveLength(2),
    );
  });

  it('dragging Wand handles x24 onto Mittens’s Scratching post base moves the row in front of it', async () => {
    localStorage.setItem('pb.queues.show', 'week');
    const fetch = serve(ROWS);
    renderInApp(<PrintSchedule />, { clock, fetch });
    const wand = await screen.findByRole('button', { name: /^Wand handles x24, Night/ });
    const post = screen.getByRole('button', { name: /^Scratching post base, Night/ });
    document.elementFromPoint = vi.fn(() => post);
    fireEvent.pointerDown(wand, { pointerType: 'mouse', button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(window, { clientX: 40, clientY: 60 });
    expect(
      await screen.findByText('«Wand handle» goes in front of «Scratching post base» in Night.'),
    ).toBeInTheDocument();
    fireEvent.pointerUp(window, { clientX: 40, clientY: 60 });
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/queue-rows/wand/place',
        body: { group: { newAt: 1 } },
      }),
    );
  });

  it('a plate dragged onto a Day plate says why and moves nothing', async () => {
    localStorage.setItem('pb.queues.show', 'week');
    const fetch = serve(ROWS);
    renderInApp(<PrintSchedule />, { clock, fetch });
    const wand = await screen.findByRole('button', { name: /^Wand handles x24, Night/ });
    const clips = screen.getByRole('button', { name: /^Feather clips x24, Day/ });
    document.elementFromPoint = vi.fn(() => clips);
    fireEvent.pointerDown(wand, { pointerType: 'mouse', button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(window, { clientX: 40, clientY: 120 });
    expect(
      await screen.findByText(
        'Only within Night. To move a row to another queue, change its queue in the row.',
      ),
    ).toBeInTheDocument();
    fireEvent.pointerUp(window, { clientX: 40, clientY: 120 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fetch.calls.some((call) => call.method === 'PUT')).toBe(false);
  });

  it('a viewer sees the sheet without Raise priority and Lower priority', async () => {
    localStorage.setItem('pb.queues.show', 'week');
    const user = userEvent.setup();
    renderInApp(<PrintSchedule />, {
      clock,
      fetch: serve(['printers.view', ...PRODUCTION_VIEWS]),
    });
    await user.click(await screen.findByRole('button', { name: /^Wand handles x24, Night/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Wand handles x24' });
    expect(within(sheet).queryByRole('button', { name: 'Raise priority' })).toBeNull();
    expect(within(sheet).getByRole('button', { name: 'Open the row' })).toBeInTheDocument();
  });
});
