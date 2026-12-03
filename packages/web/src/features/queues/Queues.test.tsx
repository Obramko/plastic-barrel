import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeFetch, me, PRODUCTION_VIEWS, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { PlateActions } from './PlateActions.tsx';
import { QueuesView } from './QueuesView.tsx';
import type { Queue, QueueRow } from './queries.ts';

const clock = new FakeClock(TEST_NOW);
const CAT_ROOM = '00000000-0000-4000-8000-0000000000a1';
const TABBY = '00000000-0000-4000-8000-0000000000b1';
const HANDLE = '00000000-0000-4000-8000-0000000000e1';
const CLIP = '00000000-0000-4000-8000-0000000000e2';
const HANDLES_X10 = '00000000-0000-4000-8000-0000000000f1';
const CLIPS_X24 = '00000000-0000-4000-8000-0000000000f2';

function plate(id: string, name: string, partId: string, count: number) {
  return {
    id,
    name,
    printerProfileId: TABBY,
    requiredTags: [],
    service: false,
    archived: false,
    lastPrintedAt: null,
    versions: [
      {
        id: `${id}-v1`,
        number: 1,
        createdAt: '2026-10-01T10:00:00Z',
        durationS: 4 * 3600,
        historyS: null,
        bedTempC: 60,
        yields: { [partId]: count },
        slots: [],
        roles: [],
        hasFile: true,
        filesDeletedAt: null,
        sentByName: null,
        thumbnailUrl: null,
        pauseChanges: [],
        unmapped: [],
      },
    ],
  };
}

function row(
  id: string,
  group: number,
  plateId: string,
  partId: string,
  change: Partial<QueueRow> = {},
): QueueRow {
  return {
    id,
    queueId: 'day',
    orderId: null,
    group,
    position: 0,
    plateIds: [plateId],
    targets: { [partId]: 66 },
    rules: {},
    progress: { [partId]: { target: 66, made: 30, printing: 10, left: 26 } },
    done: false,
    ...change,
  };
}

const BARSIK = '00000000-0000-4000-8000-0000000000b1';
const MURKA = '00000000-0000-4000-8000-0000000000b2';

function queue(
  id: string,
  preset: Queue['preset'],
  ends: Queue['ends'],
  rows: QueueRow[],
  position: number,
): Queue {
  return {
    id,
    owner: { kind: 'location', id: CAT_ROOM },
    preset,
    name: null,
    position,
    ends,
    spoolLasts: preset === 'night',
    colour: 'series-2',
    schedulerId: 'player',
    rows,
    end: null,
  };
}

const QUEUES: Queue[] = [
  queue('manual', 'manual', 'any', [], 0),
  queue(
    'day',
    'day',
    'here',
    [
      row('handles', 1, HANDLES_X10, HANDLE),
      { ...row('clips', 1, CLIPS_X24, CLIP), position: 1 },
      row('made', 2, HANDLES_X10, HANDLE, { done: true }),
    ],
    1,
  ),
  queue('night', 'night', 'away', [], 2),
  {
    ...queue('rest', 'rest', 'any', [], 3),
    shift: {
      only: [],
      notOnly: [BARSIK],
      someOf: [BARSIK, MURKA, `${BARSIK.slice(0, -2)}c1`, `${BARSIK.slice(0, -2)}c2`],
      noneOf: [MURKA],
    },
  },
];

const LONGEST = {
  id: 'longest-plate-first',
  name: 'Longest plate first',
  builtIn: false,
  imagines: true,
  lastSeenAt: '2026-11-24T08:55:00.000Z',
  waitingSince: null,
  waitingPrinterIds: [],
};
const PLAYER = { ...LONGEST, id: 'player', name: 'Simple player', builtIn: true, lastSeenAt: null };

function serve(permissions: string[], schedulers: object[] = [PLAYER], pauses: object[] = []) {
  return fakeFetch((method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: me({ permissions }) };
    if (path === '/api/schedulers') return { status: 200, body: { schedulers } };
    if (path === '/api/pauses' && method === 'GET') return { status: 200, body: { pauses } };
    if (path === '/api/settings') {
      const values = { language: 'en', timeZone: 'UTC' };
      return { status: 200, body: { farm: values, mine: {}, effective: values } };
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
    if (path === '/api/presence/calendar') {
      return {
        status: 200,
        body: {
          from: '2026-11-24',
          to: '2026-11-24',
          operators: [
            { userId: BARSIK, username: 'Barsik' },
            { userId: MURKA, username: 'Murka' },
          ],
          locations: [],
        },
      };
    }
    if (path === '/api/plates') {
      return {
        status: 200,
        body: [
          plate(HANDLES_X10, 'Wand handles x10', HANDLE, 10),
          plate(CLIPS_X24, 'Feather clips x24', CLIP, 24),
        ],
      };
    }
    if (path === '/api/parts') {
      return {
        status: 200,
        body: [
          { id: HANDLE, name: 'Wand handle', archived: false, imageId: null, roles: [] },
          { id: CLIP, name: 'Feather clip', archived: false, imageId: null, roles: [] },
        ],
      };
    }
    if (path === '/api/printer-profiles')
      return { status: 200, body: [{ id: TABBY, name: 'Tabby 250' }] };
    if (method === 'GET') return { status: 200, body: [] };
    return { status: 201, body: {} };
  });
}

describe('the scheduler of a queue (rethink spec 11.6b)', () => {
  it('without an outside scheduler a queue names none', async () => {
    renderInApp(<QueuesView />, {
      clock,
      fetch: serve(['printers.view', ...PRODUCTION_VIEWS, 'queues.manage']),
    });
    await screen.findByRole('region', { name: 'Day' });
    expect(screen.queryByText(/Picked by/)).toBeNull();
  });

  it('with one, each queue says who picks its plates, Manual too, and an admin gives Night to it', async () => {
    const user = userEvent.setup();
    const fetch = serve(['printers.view', ...PRODUCTION_VIEWS, 'queues.manage'], [PLAYER, LONGEST]);
    renderInApp(<QueuesView />, { clock, fetch });
    const night = await screen.findByRole('region', { name: 'Night' });
    expect(await within(night).findByText('Picked by Simple player')).toBeInTheDocument();
    const manual = screen.getByRole('region', { name: 'Manual' });
    await user.click(within(manual).getByRole('button', { name: 'Queue actions' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Pause the queue…',
      'Scheduler',
    ]);
    await user.keyboard('{Escape}');
    await user.click(within(night).getByRole('button', { name: 'Queue actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Scheduler' }));
    const dialog = await screen.findByRole('dialog', { name: 'Scheduler of Night' });
    expect(within(dialog).getByText(/Last seen at 08:55/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('radio', { name: /Longest plate first/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(
        fetch.calls.find(
          (call) => call.method === 'PUT' && call.path === '/api/queues/night/scheduler',
        )?.body,
      ).toEqual({ schedulerId: 'longest-plate-first' }),
    );
  });
});

describe('the days of the week and the window of a queue (rethink spec 6.6)', () => {
  it('ticks Saturday and Sunday and sets a window', async () => {
    const user = userEvent.setup();
    const fetch = serve(['printers.view', ...PRODUCTION_VIEWS, 'queues.manage']);
    renderInApp(<QueuesView />, { clock, fetch });
    const night = await screen.findByRole('region', { name: 'Night' });
    await user.click(within(night).getByRole('button', { name: 'Queue actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Name, colour and conditions' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Sat' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'Sun' }));
    await user.type(within(dialog).getByLabelText('From, day'), '2026-12-01');
    await user.type(within(dialog).getByLabelText('To, day'), '2026-12-05');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(
        fetch.calls.find((call) => call.method === 'PATCH' && call.path === '/api/queues/night')
          ?.body,
      ).toMatchObject({
        days: [6, 7],
        from: '2026-12-01T00:00:00.000Z',
        to: '2026-12-06T00:00:00.000Z',
      }),
    );
  });
});

describe('who is on shift (queue who is on shift spec)', () => {
  it('puts Barsik under Only these people and Murka under None of these people', async () => {
    const user = userEvent.setup();
    const fetch = serve(['printers.view', ...PRODUCTION_VIEWS, 'queues.manage', 'presence.view']);
    renderInApp(<QueuesView />, { clock, fetch });
    const night = await screen.findByRole('region', { name: 'Night' });
    await user.click(within(night).getByRole('button', { name: 'Queue actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Name, colour and conditions' }));
    const dialog = await screen.findByRole('dialog');
    const section = within(dialog).getByRole('group', { name: 'Who is on shift' });
    expect(within(section).getAllByText('Off')).toHaveLength(4);
    await user.click(
      await within(section).findByRole('button', { name: /Add a person to Only these people/ }),
    );
    await user.click(await screen.findByRole('option', { name: 'Barsik' }));
    await user.click(
      within(section).getByRole('button', { name: /Add a person to None of these people/ }),
    );
    await user.click(await screen.findByRole('option', { name: 'Murka' }));
    expect(
      within(section).getByRole('button', { name: 'Take Barsik out of Only these people' }),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(
        fetch.calls.find((call) => call.method === 'PATCH' && call.path === '/api/queues/night')
          ?.body,
      ).toMatchObject({ shift: { only: [BARSIK], notOnly: [], someOf: [], noneOf: [MURKA] } }),
    );
  });
});

describe('the conditions line names who is on shift', () => {
  it('after the other conditions, two names a line and “+2” past them', async () => {
    const fetch = serve(['printers.view', ...PRODUCTION_VIEWS, 'presence.view']);
    renderInApp(<QueuesView />, { clock, fetch });
    const rest = await screen.findByRole('region', { name: 'The rest' });
    expect(
      await within(rest).findByText(
        'not only Barsik · someone of Barsik, Murka +2 · none of Murka',
      ),
    ).toBeInTheDocument();
  });
});

describe('pauses and splits (rethink spec 11.7)', () => {
  const rows = ['printers.view', ...PRODUCTION_VIEWS, 'queues.rows'];

  it('pauses a row until a time from its menu', async () => {
    const user = userEvent.setup();
    const fetch = serve(rows);
    renderInApp(<QueuesView />, { clock, fetch });
    const day = await screen.findByRole('region', { name: 'Day' });
    await within(day).findByText('Wand handle');
    await user.click(within(day).getAllByRole('button', { name: 'Row actions' })[0] as HTMLElement);
    await user.click(screen.getByRole('menuitem', { name: 'Pause the row…' }));
    const dialog = await screen.findByRole('dialog', { name: /^Pause «/ });
    await user.click(within(dialog).getByRole('radio', { name: /At a set time/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Pause' }));
    await waitFor(() =>
      expect(
        fetch.calls.find((call) => call.method === 'PUT' && call.path === '/api/pauses/row/handles')
          ?.body,
      ).toEqual({ until: expect.stringMatching(/T08:00:00/) }),
    );
  });

  it('a row from an order offers Add to another queue instead of Split, with no cap by default', async () => {
    const user = userEvent.setup();
    const base = serve(['printers.view', ...PRODUCTION_VIEWS, 'queues.rows']);
    const queues = QUEUES.map((one) =>
      one.id === 'day'
        ? {
            ...one,
            rows: one.rows.map((r) =>
              r.id === 'handles' ? { ...r, orderId: 'wands', targets: { [HANDLE]: null } } : r,
            ),
          }
        : one,
    );
    const posted: Array<{ path: string; body: unknown }> = [];
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const path = new URL(request.url).pathname;
      if (path === `/api/locations/${CAT_ROOM}/queues`) return Response.json(queues);
      if (request.method === 'POST' && path.endsWith('/rows')) {
        posted.push({ path, body: await request.json() });
        return Response.json(row('new', 1, HANDLES_X10, HANDLE), { status: 201 });
      }
      return base(input, init);
    }) as typeof globalThis.fetch;
    renderInApp(<QueuesView />, { clock, fetch });
    const day = await screen.findByRole('region', { name: 'Day' });
    await within(day).findByText('Wand handle');
    await user.click(within(day).getAllByRole('button', { name: 'Row actions' })[0] as HTMLElement);
    expect(screen.queryByRole('menuitem', { name: 'Split…' })).toBeNull();
    await user.click(screen.getByRole('menuitem', { name: 'Add to another queue…' }));
    const dialog = await screen.findByRole('dialog', { name: /^Add «.*» to another queue/ });
    await user.click(within(dialog).getByRole('button', { name: /Into the queue/ }));
    await user.click(await screen.findByRole('option', { name: 'Night' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(posted).toEqual([
        {
          path: '/api/queues/night/rows',
          body: {
            orderId: 'wands',
            plateIds: [HANDLES_X10],
            targets: { [HANDLE]: null },
            rules: {},
            group: { newAt: 1 },
          },
        },
      ]),
    );
  });

  it('Add to another queue leaves out a queue that has a row of the order for the part already', async () => {
    const user = userEvent.setup();
    const base = serve(['printers.view', ...PRODUCTION_VIEWS, 'queues.rows']);
    const fromWands = (r: QueueRow): QueueRow => ({
      ...r,
      orderId: 'wands',
      targets: { [HANDLE]: null },
    });
    const queues = QUEUES.map((one) => {
      if (one.id === 'day') {
        return { ...one, rows: one.rows.map((r) => (r.id === 'handles' ? fromWands(r) : r)) };
      }
      if (one.id === 'night') {
        return { ...one, rows: [fromWands(row('night-handles', 1, HANDLES_X10, HANDLE))] };
      }
      return one;
    });
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const path = new URL(request.url).pathname;
      if (path === `/api/locations/${CAT_ROOM}/queues`) return Response.json(queues);
      return base(input, init);
    }) as typeof globalThis.fetch;
    renderInApp(<QueuesView />, { clock, fetch });
    const day = await screen.findByRole('region', { name: 'Day' });
    await within(day).findByText('Wand handle');
    await user.click(within(day).getAllByRole('button', { name: 'Row actions' })[0] as HTMLElement);
    await user.click(screen.getByRole('menuitem', { name: 'Add to another queue…' }));
    const dialog = await screen.findByRole('dialog', { name: /^Add «.*» to another queue/ });
    await user.click(within(dialog).getByRole('button', { name: /Into the queue/ }));
    const names = (await screen.findAllByRole('option')).map((option) => option.textContent);
    expect(names).toEqual(['Manual', 'The rest']);
  });

  it('shows a paused part on its rows, and splits a row into another queue', async () => {
    const user = userEvent.setup();
    const pause = {
      kind: 'part',
      targetId: HANDLE,
      until: null,
      by: 'tiger',
      at: TEST_NOW.toISOString(),
    };
    const fetch = serve(rows, [PLAYER], [pause]);
    renderInApp(<QueuesView />, { clock, fetch });
    const day = await screen.findByRole('region', { name: 'Day' });
    expect(
      await within(day).findByText('Wand handle paused across the farm · tiger'),
    ).toBeVisible();
    await user.click(within(day).getAllByRole('button', { name: 'Row actions' })[0] as HTMLElement);
    await user.click(screen.getByRole('menuitem', { name: 'Split…' }));
    const dialog = await screen.findByRole('dialog', { name: /^Split «/ });
    await user.click(within(dialog).getByRole('button', { name: 'Split' }));
    await waitFor(() =>
      expect(
        fetch.calls.find(
          (call) => call.method === 'POST' && call.path === '/api/queue-rows/handles/split',
        )?.body,
      ).toMatchObject({ queueId: 'day', parts: { [HANDLE]: expect.any(Number) } }),
    );
  });
});

describe('the queues of a location', () => {
  it('shows the four queues, a group as one block and the done rows folded', async () => {
    renderInApp(<QueuesView />, {
      clock,
      fetch: serve(['printers.view', ...PRODUCTION_VIEWS, 'queues.rows']),
    });
    const day = await screen.findByRole('region', { name: 'Day' });
    expect(within(day).getByText('Ends while someone is here')).toBeInTheDocument();
    const rows = within(day).getByRole('list', { name: 'Rows of Day' });
    // One group of two rows: its number once.
    expect(within(rows).getAllByText('Group 1')).toHaveLength(1);
    expect(await within(rows).findByText('Wand handle')).toBeInTheDocument();
    expect(within(rows).getByText('Feather clip')).toBeInTheDocument();
    expect(within(day).getByRole('button', { name: /Done/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Manual' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'The rest' })).toBeInTheDocument();
    // The time bars have a page of their own under the calendar.
    expect(screen.queryByRole('radiogroup', { name: 'Show' })).toBeNull();
  });

  it('a row of an order the forecast ends after its deadline says so', async () => {
    const base = serve(['printers.view', ...PRODUCTION_VIEWS, 'queues.rows']);
    const order = {
      id: 'wands',
      name: 'Wands for the cat café',
      deadline: '2026-11-25T23:59:00.000Z',
    };
    const queues = QUEUES.map((one) =>
      one.id === 'day'
        ? {
            ...one,
            rows: one.rows.map((r) => (r.id === 'handles' ? { ...r, orderId: 'wands' } : r)),
          }
        : one,
    );
    const answers: Record<string, unknown> = {
      '/api/orders': [{ ...order, state: 'active', needs: [] }],
      '/api/orders/forecast': [{ orderId: 'wands', at: '2026-11-27T10:00:00.000Z', late: true }],
      [`/api/locations/${CAT_ROOM}/queues`]: queues,
    };
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const answer = answers[new URL(request.url).pathname];
      if (answer === undefined) return base(input, init);
      return new Response(JSON.stringify(answer), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof globalThis.fetch;
    renderInApp(<QueuesView />, { clock, fetch });
    const day = await screen.findByRole('region', { name: 'Day' });
    expect(await within(day).findByText('Late: the forecast ends it Nov 27')).toBeInTheDocument();
  });

  it('an operator adds prints but has no queue menu', async () => {
    renderInApp(<QueuesView />, {
      clock,
      fetch: serve(['printers.view', ...PRODUCTION_VIEWS, 'queues.rows']),
    });
    const day = await screen.findByRole('region', { name: 'Day' });
    expect(within(day).getByRole('button', { name: 'Add print' })).toBeInTheDocument();
    expect(within(day).queryByRole('button', { name: 'Queue actions' })).toBeNull();
  });

  it('the priority list offers new groups between the groups', async () => {
    const user = userEvent.setup();
    renderInApp(<QueuesView />, {
      clock,
      fetch: serve(['printers.view', ...PRODUCTION_VIEWS, 'queues.rows', 'queues.manage']),
    });
    const night = await screen.findByRole('region', { name: 'Day' });
    await within(night).findByText('Wand handle');
    await user.click(within(night).getByRole('button', { name: 'Add print' }));
    const dialog = await screen.findByRole('dialog', { name: 'Print in the queue' });
    await user.click(within(dialog).getByRole('button', { name: /Priority/ }));
    const options = (await screen.findAllByRole('option')).map((option) => option.textContent);
    expect(options).toEqual([
      'New group, first',
      'Group 1, with «Wand handle», «Feather clip»',
      'New group, last',
    ]);
  });

  it('Add print offers the active order that needs the plate’s part, and its count is a cap that may stay empty', async () => {
    const user = userEvent.setup();
    const base = serve(['printers.view', ...PRODUCTION_VIEWS, 'queues.rows']);
    const wands = {
      id: 'wands',
      name: 'Cat wands',
      deadline: null,
      customerId: null,
      target: { kind: 'part', partId: HANDLE, count: 40 },
      state: 'active',
      parts: [],
      createdAt: '2026-11-20T10:00:00.000Z',
      needs: [{ partId: HANDLE, required: 40, margin: 0, made: 22, printing: 4, left: 14 }],
      demand: {},
    };
    const posted: unknown[] = [];
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const path = new URL(request.url).pathname;
      if (path === '/api/orders') return Response.json([wands]);
      if (path === '/api/queues/day/rows' && request.method === 'POST') {
        posted.push(await request.json());
        return Response.json(row('new', 3, HANDLES_X10, HANDLE), { status: 201 });
      }
      return base(input, init);
    }) as typeof globalThis.fetch;
    renderInApp(<QueuesView />, { clock, fetch });
    const day = await screen.findByRole('region', { name: 'Day' });
    await within(day).findByText('Wand handle');
    await user.click(within(day).getByRole('button', { name: 'Add print' }));
    const dialog = await screen.findByRole('dialog', { name: 'Print in the queue' });
    await user.click(within(dialog).getByRole('button', { name: /Plate/ }));
    await user.click(await screen.findByRole('option', { name: /Wand handles x10/ }));
    const choice = within(dialog).getByRole('radiogroup', { name: 'For' });
    expect(within(choice).getByRole('radio', { name: /Outside orders/ })).toBeChecked();
    expect(within(dialog).getByText('How many to make')).toBeInTheDocument();
    await user.click(within(choice).getByRole('radio', { name: /Cat wands.*14 of 40/ }));
    expect(within(dialog).getByText('Not more than from this queue')).toBeInTheDocument();
    await user.clear(within(dialog).getByRole('textbox', { name: 'Wand handle' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add print' }));
    await waitFor(() =>
      expect(posted).toEqual([
        expect.objectContaining({ orderId: 'wands', targets: { [HANDLE]: null } }),
      ]),
    );
  });

  it('Change takes a row out of its order and asks how many to make', async () => {
    const user = userEvent.setup();
    const base = serve(['printers.view', ...PRODUCTION_VIEWS, 'queues.rows']);
    const wands = {
      id: 'wands',
      name: 'Cat wands',
      deadline: null,
      customerId: null,
      target: { kind: 'part', partId: HANDLE, count: 40 },
      state: 'active',
      parts: [],
      createdAt: '2026-11-20T10:00:00.000Z',
      needs: [{ partId: HANDLE, required: 40, margin: 0, made: 22, printing: 4, left: 14 }],
      demand: {},
    };
    const queues = QUEUES.map((one) =>
      one.id === 'day'
        ? {
            ...one,
            rows: one.rows.map((r) =>
              r.id === 'handles' ? { ...r, orderId: 'wands', targets: { [HANDLE]: null } } : r,
            ),
          }
        : one,
    );
    const patched: unknown[] = [];
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const path = new URL(request.url).pathname;
      if (path === '/api/orders') return Response.json([wands]);
      if (path === `/api/locations/${CAT_ROOM}/queues`) return Response.json(queues);
      if (path === '/api/queue-rows/handles' && request.method === 'PATCH') {
        patched.push(await request.json());
        return Response.json(row('handles', 1, HANDLES_X10, HANDLE));
      }
      return base(input, init);
    }) as typeof globalThis.fetch;
    renderInApp(<QueuesView />, { clock, fetch });
    const day = await screen.findByRole('region', { name: 'Day' });
    await within(day).findByText('Wand handle');
    await user.click(within(day).getAllByRole('button', { name: 'Row actions' })[0] as HTMLElement);
    await user.click(screen.getByRole('menuitem', { name: 'Change' }));
    const dialog = await screen.findByRole('dialog', { name: 'Print in the queue' });
    const choice = within(dialog).getByRole('radiogroup', { name: 'For' });
    expect(within(choice).getByRole('radio', { name: /Cat wands.*14 of 40/ })).toBeChecked();
    await user.click(within(choice).getByRole('radio', { name: /Outside orders/ }));
    expect(within(dialog).getByText('How many to make')).toBeInTheDocument();
    const count = within(dialog).getByRole('textbox', { name: 'Wand handle' });
    await user.clear(count);
    await user.type(count, '8');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(patched).toEqual([
        expect.objectContaining({ orderId: null, targets: { [HANDLE]: 8 } }),
      ]),
    );
  });

  it('the queue dialog gives Night a colour of the set or any other', async () => {
    const user = userEvent.setup();
    const fetch = serve(['printers.view', ...PRODUCTION_VIEWS, 'queues.rows', 'queues.manage']);
    renderInApp(<QueuesView />, { clock, fetch });
    const night = await screen.findByRole('region', { name: 'Night' });
    await user.click(within(night).getByRole('button', { name: 'Queue actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Name, colour and conditions' }));
    const dialog = await screen.findByRole('dialog', { name: 'Queue Night' });
    const colours = within(dialog).getByRole('listbox', { name: 'Colour' });
    expect(within(colours).getAllByRole('option')).toHaveLength(8);
    expect(within(colours).getByRole('option', { name: 'blue' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await user.click(within(colours).getByRole('option', { name: 'yellow' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PATCH',
        path: '/api/queues/night',
        body: {
          name: null,
          ends: 'away',
          spoolLasts: true,
          days: [],
          from: null,
          to: null,
          colour: 'series-7',
        },
      }),
    );

    await user.click(within(night).getByRole('button', { name: 'Queue actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Name, colour and conditions' }));
    const again = await screen.findByRole('dialog', { name: 'Queue Night' });
    await user.click(within(again).getByRole('button', { name: 'Other colour' }));
    const code = await screen.findByRole('textbox', { name: 'Colour code' });
    await user.clear(code);
    await user.type(code, '#1A2B3C');
    // The code counts once the field lets go of it.
    await user.tab();
    await user.keyboard('{Escape}');
    expect(within(again).getByRole('button', { name: 'Other colour' })).toBeInTheDocument();
    await user.click(within(again).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PATCH',
        path: '/api/queues/night',
        body: {
          name: null,
          ends: 'away',
          spoolLasts: true,
          days: [],
          from: null,
          to: null,
          colour: '#1a2b3c',
        },
      }),
    );
  });
});

describe('plate actions on the Print tab', () => {
  it('Next on a busy printer puts two plates, 20 handles, first into its Manual queue', async () => {
    const user = userEvent.setup();
    const mittens = printer({ id: 'mittens', name: 'Mittens', state: 'printing' });
    const own = {
      ...queue('own-manual', 'manual', 'any', [], 0),
      owner: { kind: 'printer' as const, id: 'mittens' },
    };
    const fetch = fakeFetch((method, path) => {
      if (path === '/api/printers/mittens/queues') {
        return {
          status: 200,
          body: { locationId: CAT_ROOM, ownOnly: false, own: [own], location: QUEUES },
        };
      }
      if (method === 'GET') return { status: 200, body: [] };
      return { status: 201, body: {} };
    });
    renderInApp(
      <PlateActions
        printer={mittens}
        canQueue
        plate={{
          plateId: HANDLES_X10,
          plateName: 'Wand handles x10',
          printS: 4 * 3600,
          parts: [{ partId: HANDLE, name: 'Wand handle', count: 10 }],
        }}
        onPrint={() => {}}
      />,
      { clock, fetch },
    );
    await user.click(await screen.findByRole('button', { name: 'Next' }));
    const dialog = await screen.findByRole('dialog', { name: 'Put next' });
    await user.click(within(dialog).getByRole('button', { name: 'More' }));
    await user.click(within(dialog).getByRole('button', { name: 'Put next' }));
    await waitFor(() =>
      expect(fetch.calls.filter((call) => call.method === 'POST')).toEqual([
        {
          method: 'POST',
          path: '/api/queues/own-manual/rows',
          body: {
            plateIds: [HANDLES_X10],
            targets: { [HANDLE]: 20 },
            rules: {},
            group: { newAt: 1 },
          },
        },
      ]),
    );
  });
});
