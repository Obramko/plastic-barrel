import { FakeClock } from '@plastic-barrel/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeFetch, me, PRODUCTION_VIEWS, TEST_NOW } from '../../../test/fixtures.ts';
import { renderInApp } from '../../../test/render.tsx';
import type { Queue, QueueRow } from '../queries.ts';
import { type HistoryData, PIECE_MS } from './history.ts';
import { PrintSchedule } from './PrintSchedule.tsx';
import type { BarRun } from './queries.ts';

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
    teams: [],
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
  loop: null as { id: string; pass: number } | null,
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
      loop: null as BarRun['loop'],
    },
  ],
  presence: [{ from: '2026-10-27T08:00:00.000Z', to: '2026-10-27T18:00:00.000Z' }],
  blocks: [],
  measurements: [] as Array<{ printerId: string; from: string; to: string; forced: boolean }>,
  queues: QUEUES,
};

/** The pieces of the past the time bars asked for, by their start. */
const asked: string[] = [];

/** The tolerances the time bars were asked to preview, in the order they were asked. */
const previews: string[] = [];

const NO_HISTORY: HistoryData = {
  from: BARS.from,
  to: BARS.now,
  oldestAt: null,
  settled: true,
  runs: [],
  checks: [],
  offline: [],
  restarts: [],
  presence: [],
};

function serve(permissions: string[], bars: typeof BARS = BARS, history: HistoryData = NO_HISTORY) {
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
    if (path === `/api/locations/${CAT_ROOM}/history`) {
      asked.push(query.get('from') ?? '');
      return { status: 200, body: history };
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
  asked.length = 0;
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

describe('a file that repeats its plate (repeated G-code design 5.7)', () => {
  const at = (hour: number, minute = 0) =>
    new Date(Date.UTC(2026, 9, 27, hour, minute)).toISOString();
  /** `count` passes of the wand row on Whiskers from midnight, each of `minutes`, from pass `first`. */
  const passes = (count: number, minutes: number, first = 1) =>
    Array.from({ length: count }, (_, i) => ({
      ...start(
        'whiskers',
        'night',
        'wand',
        'Wand handles x24',
        at(0, i * minutes),
        at(0, (i + 1) * minutes),
      ),
      loop: { id: 'belt', pass: first + i },
    }));
  const others = BARS.starts.filter((one) => one.printerId !== 'whiskers');
  const [going] = BARS.runs;
  if (going === undefined) throw new Error('no run');

  async function shown(bars: typeof BARS, history?: HistoryData) {
    localStorage.setItem('pb.queues.show', 'week');
    // An hour of the week is over eight pixels wide.
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1680);
    const fetch = serve(ROWS, bars, history);
    renderInApp(<PrintSchedule />, { clock, fetch });
    return { fetch, region: await screen.findByRole('region', { name: 'Time bars' }) };
  }

  it('is one bar in the forecast, with a border where a pass ends', async () => {
    const { region } = await shown({ ...BARS, starts: [...passes(3, 180), ...others] });
    const plates = await within(region).findAllByRole('button', { name: /^Wand handles x24/ });
    expect(plates.map((one) => one.getAttribute('aria-label'))).toEqual([
      'Wand handles x24, Night, 00:00–03:00, pass 1 of 3, all until 09:00',
      'Wand handles x24, Night, 03:00–06:00, pass 2 of 3, all until 09:00',
      'Wand handles x24, Night, 06:00–09:00, pass 3 of 3',
    ]);
    // Its name stands once, on the bar.
    expect(within(region).getByText(/^Wand handles x24 · 3 passes/)).toBeInTheDocument();
    expect(plates.every((one) => one.textContent === '')).toBe(true);
    expect(plates[1]).toHaveClass('rounded-l-none', 'rounded-r-none');
    expect(plates[1]).not.toHaveClass('border-l-0');
    expect(within(region).getByText('one file prints the plate several times')).toBeInTheDocument();
  });

  it('keeps its mark and its words when the passes are too short for borders', async () => {
    const { region } = await shown({ ...BARS, starts: [...passes(60, 5), ...others] });
    const plates = await within(region).findAllByRole('button', { name: /^Wand handles x24/ });
    expect(plates[1]).toHaveClass('border-l-0');
    expect(within(region).getByText(/^Wand handles x24 · 60 passes/)).toBeInTheDocument();
  });

  it('that prints now goes on into its passes to come as one bar', async () => {
    const run = {
      ...going,
      plateName: 'Wand handles x24',
      startedAt: '2026-10-26T21:00:00.000Z',
      pauses: [],
      endsAt: at(0),
      loop: { id: 'belt', pass: 3, planned: 5, endsAt: at(6) },
    };
    const { region } = await shown({
      ...BARS,
      runs: [run],
      starts: [...passes(2, 180, 4), ...others],
    });
    expect(
      await within(region).findByRole('img', {
        name: /^Printing: Wand handles x24, 21:00–.*, pass 3 of 5, all until 06:00$/,
      }),
    ).toHaveClass('rounded-r-none');
    const [next] = within(region).getAllByRole('button', { name: /^Wand handles x24/ });
    expect(next).toHaveClass('border-busy', 'rounded-l-none');
    expect(next).not.toHaveClass('border-dashed');
    expect(within(region).getByText(/^Wand handles x24 · pass 3 of 5/)).toBeInTheDocument();
  });

  it('that a person started shows the passes its printer still makes', async () => {
    const run = { ...going, loop: { id: 'belt', pass: 2, planned: 7, endsAt: at(20) } };
    const { region } = await shown({ ...BARS, runs: [run], starts: others });
    expect(
      await within(region).findByRole('img', { name: /, pass 2 of 7, all until 20:00/ }),
    ).toBeInTheDocument();
    expect(within(region).getByText(/^Wand handles x10 · pass 2 of 7/)).toBeInTheDocument();
  });

  it('without an end says only which pass prints', async () => {
    const run = { ...going, loop: { id: 'belt', pass: 2, planned: null, endsAt: null } };
    const { region } = await shown({ ...BARS, runs: [run], starts: others });
    expect(await within(region).findByRole('img', { name: /, pass 2(,|$)/ })).toBeInTheDocument();
    expect(within(region).getByText(/^Wand handles x10 · pass 2$/)).toBeInTheDocument();
  });

  it('dragged by any of its passes moves its row', async () => {
    const { region, fetch } = await shown({ ...BARS, starts: [...passes(3, 180), ...others] });
    const [, second] = await within(region).findAllByRole('button', { name: /^Wand handles x24/ });
    const post = within(region).getByRole('button', { name: /^Scratching post base, Night/ });
    document.elementFromPoint = vi.fn(() => post);
    if (second === undefined) throw new Error('no second pass');
    fireEvent.pointerDown(second, { pointerType: 'mouse', button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(window, { clientX: 40, clientY: 60 });
    fireEvent.pointerUp(window, { clientX: 40, clientY: 60 });
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/queue-rows/wand/place',
        body: { group: { newAt: 1 } },
      }),
    );
  });

  it('names the pass in the sheet of a plate', async () => {
    const { region } = await shown({ ...BARS, starts: [...passes(3, 180), ...others] });
    const [, second] = await within(region).findAllByRole('button', { name: /^Wand handles x24/ });
    await userEvent.setup().click(second as HTMLElement);
    const sheet = await screen.findByRole('dialog', { name: 'Wand handles x24' });
    expect(within(sheet).getByText(/^pass 2 of 3, all until .*09:00$/)).toBeInTheDocument();
  });

  it('looks the same once it is past, and its sheet names the pass', async () => {
    const day = (hour: number) => `2026-10-25T${String(hour).padStart(2, '0')}:00:00.000Z`;
    const runs = [1, 2, 3].map((number) =>
      past(`pass-${number}`, {
        startedAt: day(6 + number * 2),
        endedAt: day(8 + number * 2),
        loop: { id: 'pass-1', pass: number },
      }),
    );
    const { region } = await shown(BARS, { ...NO_HISTORY, oldestAt: day(8), runs });
    const user = userEvent.setup();
    const second = await within(region).findByRole('button', {
      name: 'Printed: Laser mouse shell, 10:00–12:00, pass 2 of 3, all until 14:00',
    });
    expect(second).toHaveClass('rounded-l-none', 'rounded-r-none');
    expect(within(region).getByText(/^Laser mouse shell · 3 passes/)).toBeInTheDocument();
    await user.click(second);
    const sheet = await screen.findByRole('dialog', { name: 'Laser mouse shell' });
    expect(within(sheet).getByText(/^pass 2 of 3, all until .*14:00$/)).toBeInTheDocument();
  });

  it('leaves the bar of an ordinary print as it was', async () => {
    const { region } = await shown(BARS);
    const wand = await within(region).findByRole('button', { name: /^Wand handles x24, Night/ });
    expect(wand).toHaveTextContent('Wand handles x24');
    expect(wand).toHaveClass('border-dashed', 'min-w-1.5');
    expect(within(region).queryByText('one file prints the plate several times')).toBeNull();
  });
});

/** A print of 25 October, the day before the bars' today. */
function past(id: string, change: Partial<HistoryData['runs'][number]> = {}) {
  return {
    printerId: 'tom',
    runId: id,
    plateName: 'Laser mouse shell',
    rowId: null,
    startedAt: '2026-10-25T08:00:00.000Z',
    printed: true,
    endedAt: '2026-10-25T10:00:00.000Z',
    outcome: 'complete' as const,
    reason: null,
    cancelledBy: null,
    slicedS: 7200,
    pauses: [],
    spoolChanges: [],
    clearedAt: '2026-10-25T10:30:00.000Z',
    clearedBy: 'barsik',
    waiting: false,
    parts: { good: 4, total: 4 },
    loop: null,
    ...change,
  };
}

describe('the past on the time bars (print history spec)', () => {
  const HISTORY: HistoryData = {
    ...NO_HISTORY,
    oldestAt: '2026-10-03T07:30:00.000Z',
    runs: [
      past('done', {
        spoolChanges: [
          {
            slot: 0,
            at: '2026-10-25T09:12:00.000Z',
            from: { spoolId: '9', filamentId: '3', manual: null },
            to: { spoolId: '14', filamentId: '3', manual: null },
          },
        ],
      }),
      past('failed', {
        startedAt: '2026-10-25T11:00:00.000Z',
        endedAt: '2026-10-25T12:00:00.000Z',
        outcome: 'error',
        reason: 'Move out of range',
        parts: { good: 0, total: 4 },
      }),
      past('cancelled', {
        startedAt: '2026-10-25T15:00:00.000Z',
        endedAt: '2026-10-25T16:00:00.000Z',
        outcome: 'cancelled',
        reason: 'cancelled',
        cancelledBy: 'bob',
        waiting: true,
        clearedAt: null,
        clearedBy: null,
        parts: null,
      }),
    ],
    checks: [
      {
        printerId: 'tom',
        from: '2026-10-25T12:00:00.000Z',
        to: '2026-10-25T14:00:00.000Z',
        reason: 'print_failed',
        by: 'barsik',
      },
    ],
    offline: [
      { printerId: 'mittens', from: '2026-10-23T10:00:00.000Z', to: '2026-10-25T09:00:00.000Z' },
    ],
    restarts: [{ printerId: 'tom', at: '2026-10-25T13:55:00.000Z', by: null }],
    presence: [{ from: '2026-10-25T08:00:00.000Z', to: '2026-10-25T18:00:00.000Z' }],
  };

  /** A screen 1200 px wide, which jsdom does not lay out; a scroll goes there at once. */
  function onScreen() {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
    Element.prototype.scrollTo = function (this: Element, options?: ScrollToOptions | number) {
      if (typeof options !== 'object') return;
      this.scrollLeft = Math.max(0, options.left ?? 0);
      fireEvent.scroll(this);
    } as Element['scrollTo'];
  }

  async function week(history = HISTORY, bars = BARS) {
    onScreen();
    localStorage.setItem('pb.queues.show', 'week');
    const fetch = serve(ROWS, bars, history);
    renderInApp(<PrintSchedule />, { clock, fetch });
    const region = await screen.findByRole('region', { name: 'Time bars' });
    return { fetch, region, user: userEvent.setup() };
  }

  it('an ended print says how it ended, in the colour of its end', async () => {
    const { region } = await week();
    const failed = await within(region).findByRole('button', {
      name: 'Failed: Laser mouse shell, 11:00–12:00, Move out of range',
    });
    expect(failed).toHaveClass('bg-err');
    expect(
      within(region).getByRole('button', {
        name: 'Cancelled: Laser mouse shell, 15:00–16:00, cancelled by bob',
      }),
    ).toHaveClass('bg-muted');
    expect(
      within(region).getByRole('button', { name: 'Printed: Laser mouse shell, 08:00–10:00' }),
    ).toHaveClass('bg-rule');
  });

  it('marks a spool change, a check, a time offline and a restart, each in one line', async () => {
    const { region } = await week();
    for (const name of [
      '09:12 spool: №14 instead of №9',
      'waited for a check 12:00–14:00: Print failed, checked by barsik',
      'offline Fri, Oct 23, 10:00 – Sun, Oct 25, 09:00',
      'Klipper restarted at 13:55',
    ]) {
      expect(await within(region).findByRole('img', { name })).toBeInTheDocument();
    }
  });

  it('the legend names only what is on the screen', async () => {
    const { region, user } = await week();
    expect(await within(region).findByText('failed')).toBeInTheDocument();
    expect(within(region).getByText('forecast')).toBeInTheDocument();
    for (const word of ['cancelled', 'waited for a check', 'was offline', 'Klipper restart']) {
      expect(within(region).getByText(word)).toBeInTheDocument();
    }
    expect(within(region).queryByText('bed measurement')).toBeNull();
    await user.click(within(region).getByRole('button', { name: 'Later' }));
    await waitFor(() => expect(within(region).queryByText('failed')).toBeNull());
    expect(within(region).queryByText('forecast')).toBeNull();
  });

  it('goes back to the first print and no further, loading what comes on the screen', async () => {
    const { region, user } = await week();
    const earlier = within(region).getByRole('button', { name: 'Earlier' });
    await waitFor(() => expect(earlier).toBeEnabled());
    const pieces = new Set(asked);
    expect(asked).toHaveLength(pieces.size);
    for (let press = 0; press < 6 && !earlier.hasAttribute('disabled'); press++) {
      await user.click(earlier);
    }
    expect(earlier).toBeDisabled();
    expect(within(region).getByText(/^Sat, Oct 3 –/)).toBeInTheDocument();
    const first = Math.floor(Date.parse('2026-10-03T00:00:00Z') / PIECE_MS) * PIECE_MS;
    await waitFor(() => expect(asked).toContain(new Date(first).toISOString()));
    // A settled piece is not asked for again, and none before the first print is.
    expect(new Set(asked).size).toBe(asked.length);
    expect(asked.every((from) => Date.parse(from) >= first)).toBe(true);
    await user.click(within(region).getByRole('button', { name: 'Today' }));
    expect(within(region).getByRole('button', { name: 'Today' })).toBeDisabled();
  });

  it('a location that never printed starts today', async () => {
    const { region } = await week(NO_HISTORY);
    await waitFor(() => expect(asked.length).toBeGreaterThan(0));
    expect(within(region).getByRole('button', { name: 'Earlier' })).toBeDisabled();
  });

  it('a print that ended today is drawn once, with how it ended', async () => {
    const [going] = BARS.runs;
    if (going === undefined) throw new Error('no run');
    const ended = { ...going, ended: true, endsAt: '2026-10-26T20:40:00.000Z' };
    const { region } = await week(
      {
        ...HISTORY,
        runs: [
          past('run-1', {
            printerId: 'whiskers',
            plateName: ended.plateName,
            startedAt: ended.startedAt,
            endedAt: ended.endsAt,
            outcome: 'error',
          }),
        ],
      },
      { ...BARS, runs: [ended] },
    );
    await within(region).findByRole('button', { name: /^Failed: Wand handles x10/ });
    expect(within(region).queryByRole('img', { name: /^Printed: Wand handles x10/ })).toBeNull();
  });

  it('says when the past could not be read, and still shows the forecast', async () => {
    onScreen();
    const working = serve(ROWS);
    renderInApp(<PrintSchedule />, {
      clock,
      fetch: Object.assign(
        (input: Parameters<typeof working>[0], init?: Parameters<typeof working>[1]) => {
          const url = input instanceof Request ? input.url : String(input);
          return url.includes('/history')
            ? Promise.resolve(new Response('{}', { status: 500 }))
            : working(input, init);
        },
        { calls: working.calls },
      ) as typeof working,
    });
    expect(
      await screen.findByText('Could not load the past.', {}, { timeout: 5000 }),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: /^Wand handles x24, Night/ })).toBeInTheDocument();
  });

  /** Opens a plate of the past and gives the lines of what it says. */
  async function openPast(change: Partial<HistoryData['runs'][number]>, rest = {}) {
    const run = past('one', { rowId: 'post', ...change });
    const { region, user } = await week({
      ...NO_HISTORY,
      oldestAt: run.startedAt,
      runs: [run],
      ...rest,
    });
    await user.click(await within(region).findByRole('button', { name: /Laser mouse shell/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Laser mouse shell' });
    const lines = within(sheet)
      .getAllByRole('listitem')
      .map((line) => line.textContent);
    return { sheet, lines };
  }

  const spool = (spoolId: string) => ({ spoolId, filamentId: '3', manual: null });

  it('a plate of the past tells everything about its print, one line per event', async () => {
    const { sheet, lines } = await openPast(
      {
        startedAt: '2026-10-24T22:00:00.000Z',
        endedAt: '2026-10-25T03:30:00.000Z',
        outcome: 'error',
        reason: 'Move out of range',
        slicedS: 33_000,
        pauses: [
          { from: '2026-10-25T00:40:00.000Z', to: '2026-10-25T01:15:00.000Z', cause: 'runout' },
        ],
        spoolChanges: [
          { slot: 0, at: '2026-10-25T01:12:00.000Z', from: spool('9'), to: spool('14') },
        ],
        clearedAt: '2026-10-25T11:50:00.000Z',
        parts: { good: 0, total: 4 },
      },
      {
        checks: [
          {
            printerId: 'tom',
            from: '2026-10-25T03:30:00.000Z',
            to: '2026-10-25T12:00:00.000Z',
            reason: 'print_failed',
            by: 'barsik',
          },
          {
            printerId: 'tom',
            from: '2026-10-25T18:00:00.000Z',
            to: '2026-10-25T19:00:00.000Z',
            reason: 'restart',
            by: null,
          },
        ],
      },
    );
    expect(
      within(sheet).getByText(/^Tom · queue «Night» · row «Scratching post base»$/),
    ).toBeVisible();
    expect(lines).toEqual([
      'Failed at 03:30: Move out of range',
      'printed 22:00–03:30, 5 hr 30 min of 9 hr 10 min',
      'paused 00:40–01:15: filament ran out',
      '01:12 spool: №14 instead of №9',
      'waited for a check 03:30–12:00: Print failed, checked by barsik',
      'cleared by barsik at 11:50: 0 of 4 good',
    ]);
    expect(within(sheet).getByRole('link', { name: 'Open the print' })).toHaveAttribute(
      'href',
      '/printers/tom?tab=history&run=one',
    );
  });

  it('a line appears only when the event happened', async () => {
    const { sheet, lines } = await openPast({
      rowId: null,
      outcome: 'cancelled',
      reason: 'cancelled',
      cancelledBy: 'bob',
      slicedS: null,
      waiting: true,
      clearedAt: null,
      clearedBy: null,
      parts: null,
    });
    expect(within(sheet).getByText('Tom')).toBeVisible();
    expect(lines).toEqual([
      'Cancelled by bob at 10:00',
      'printed 08:00–10:00, 2 hr 0 min',
      'waits for clearing',
    ]);
  });

  it('a start that never printed says so and gives no printing time', async () => {
    const { lines } = await openPast({
      printed: false,
      outcome: 'error',
      reason: 'it did not start',
      clearedAt: null,
      clearedBy: null,
      parts: null,
    });
    expect(lines).toEqual(['Did not start at 10:00: it did not start']);
  });

  it('of many pauses the first three are listed and the rest counted', async () => {
    const { lines } = await openPast({
      pauses: [10, 20, 30, 40, 50].map((minute) => ({
        from: `2026-10-25T08:${minute}:00.000Z`,
        to: `2026-10-25T08:${minute + 2}:00.000Z`,
        cause: null,
      })),
    });
    expect(lines).toEqual([
      'Finished at 10:00',
      'printed 08:00–10:00, 2 hr 0 min of 2 hr 0 min',
      'paused 08:10–08:12',
      'paused 08:20–08:22',
      'paused 08:30–08:32',
      'and 2 more pauses',
      'cleared by barsik at 10:30: 4 of 4 good',
    ]);
  });
});
