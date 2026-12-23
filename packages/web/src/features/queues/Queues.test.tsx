import { FakeClock, nextQueueColour } from '@plastic-barrel/core';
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
    currentVersionId: `${id}-v1`,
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

const EVENING = {
  id: '00000000-0000-4000-8000-0000000000f1',
  name: 'Evening',
  userIds: [BARSIK, MURKA],
};

type Condition = Queue['conditions']['children'][number];

function tree(children: Condition[], op: 'and' | 'or' = 'and'): Queue['conditions'] {
  return { type: 'group', op, not: false, children };
}

function queue(
  id: string,
  preset: Queue['preset'],
  ends: 'any' | 'here' | 'away',
  rows: QueueRow[],
  position: number,
): Queue {
  const conditions: Condition[] = ends === 'any' ? [] : [{ type: ends, not: false }];
  if (preset === 'night') conditions.push({ type: 'spoolLasts', not: false });
  return {
    id,
    owner: { kind: 'location', id: CAT_ROOM },
    preset,
    name: null,
    position,
    conditions: tree(conditions),
    colour: 'series-2',
    teams: [],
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
    conditions: tree([
      { type: 'notOnly', not: false, userIds: [BARSIK] },
      {
        type: 'someOf',
        not: false,
        userIds: [BARSIK, MURKA, `${BARSIK.slice(0, -2)}c1`, `${BARSIK.slice(0, -2)}c2`],
      },
      { type: 'noneOf', not: false, userIds: [MURKA] },
    ]),
  },
];

/** Night's conditions as the fixture has them: ends without people, the spool lasts. */
const NIGHT_CONDITIONS = tree([
  { type: 'away', not: false },
  { type: 'spoolLasts', not: false },
]);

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

function serve(
  permissions: string[],
  schedulers: object[] = [PLAYER],
  pauses: object[] = [],
  queues: Queue[] = QUEUES,
  teams: object[] = [],
  /** Answers a request before the farm does; null leaves it to the farm. */
  first: (method: string, path: string) => { status: number; body?: unknown } | null = () => null,
) {
  return fakeFetch((method, path) => {
    const answer = first(method, path);
    if (answer !== null) return answer;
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
    if (path === `/api/locations/${CAT_ROOM}/queues`) return { status: 200, body: queues };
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
    if (path === '/api/teams') return { status: 200, body: teams };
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

/** Opens Night's dialog and gives the PATCH it sends on Save. */
async function editNight(
  user: ReturnType<typeof userEvent.setup>,
  extra: string[] = [],
  teams: object[] = [],
) {
  const fetch = serve(
    ['printers.view', ...PRODUCTION_VIEWS, 'queues.manage', ...extra],
    [PLAYER],
    [],
    QUEUES,
    teams,
  );
  renderInApp(<QueuesView />, { clock, fetch });
  const night = await screen.findByRole('region', { name: 'Night' });
  await user.click(within(night).getByRole('button', { name: 'Queue actions' }));
  await user.click(screen.getByRole('menuitem', { name: 'Name, colour and conditions' }));
  const dialog = await screen.findByRole('dialog');
  const patched = () =>
    fetch.calls.find((call) => call.method === 'PATCH' && call.path === '/api/queues/night')?.body;
  return { dialog, patched };
}

async function addCondition(
  user: ReturnType<typeof userEvent.setup>,
  place: HTMLElement,
  name: string,
) {
  const adds = within(place).getAllByRole('button', { name: 'Condition' });
  await user.click(adds[adds.length - 1] as HTMLElement);
  await user.click(await screen.findByRole('menuitem', { name }));
}

describe('the conditions of a queue as a tree (queue condition groups spec)', () => {
  it('adds the days of the week and a window to the conditions it has', async () => {
    const user = userEvent.setup();
    const { dialog, patched } = await editNight(user);
    await addCondition(user, dialog, 'Days of the week');
    await user.click(within(dialog).getByRole('button', { name: 'Sat' }));
    await user.click(within(dialog).getByRole('button', { name: 'Sun' }));
    await addCondition(user, dialog, 'Window');
    await user.type(within(dialog).getByLabelText('From, day'), '2026-12-01');
    await user.type(within(dialog).getByLabelText('To, day'), '2026-12-05');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(patched()).toMatchObject({
        conditions: tree([
          { type: 'away', not: false },
          { type: 'spoolLasts', not: false },
          { type: 'days', not: false, days: [6, 7] },
          {
            type: 'window',
            not: false,
            from: '2026-12-01T00:00:00.000Z',
            to: '2026-12-06T00:00:00.000Z',
          },
        ]),
      }),
    );
  });

  it('refuses to save a condition without people, then sends Barsik and Murka', async () => {
    const user = userEvent.setup();
    const { dialog, patched } = await editNight(user, ['presence.view']);
    await addCondition(user, dialog, 'Only these people');
    expect(within(dialog).getByText('Choose the people')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.click(
      await within(dialog).findByRole('button', { name: /Add a person to Only these people/ }),
    );
    await user.click(await screen.findByRole('option', { name: 'Barsik' }));
    await addCondition(user, dialog, 'None of these people');
    await user.click(
      within(dialog).getByRole('button', { name: /Add a person to None of these people/ }),
    );
    await user.click(await screen.findByRole('option', { name: 'Murka' }));
    expect(
      within(dialog).getByRole('button', { name: 'Take Barsik out of Only these people' }),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(patched()).toMatchObject({
        conditions: tree([
          { type: 'away', not: false },
          { type: 'spoolLasts', not: false },
          { type: 'only', not: false, userIds: [BARSIK] },
          { type: 'noneOf', not: false, userIds: [MURKA] },
        ]),
      }),
    );
  });

  it('takes a team in place of people, with no person at all', async () => {
    const user = userEvent.setup();
    const { dialog, patched } = await editNight(
      user,
      ['presence.view'],
      [{ ...EVENING, queues: [] }],
    );
    await addCondition(user, dialog, 'Only these people');
    await user.click(
      await within(dialog).findByRole('button', {
        name: /Add a person or a team to Only these people/,
      }),
    );
    expect(await screen.findByRole('option', { name: 'Barsik' })).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'Evening · 2' }));
    expect(within(dialog).getByText('Evening · 2')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(patched()).toMatchObject({
        conditions: tree([
          { type: 'away', not: false },
          { type: 'spoolLasts', not: false },
          { type: 'only', not: false, userIds: [], teamIds: [EVENING.id] },
        ]),
      }),
    );
  });

  it('builds an OR of a group and a condition turned over, with duplicate, up and remove', async () => {
    const user = userEvent.setup();
    const { dialog, patched } = await editNight(user);
    // Any (OR) at the root, a group in it with Days of the week, Sat ticked.
    await user.click(within(dialog).getAllByRole('radio', { name: 'Any (OR)' })[0] as HTMLElement);
    await user.click(within(dialog).getByRole('button', { name: 'Group' }));
    const group = within(dialog).getByRole('button', { name: 'Move the group All (AND)' })
      .parentElement?.parentElement?.parentElement as HTMLElement;
    await addCondition(user, group, 'Days of the week');
    await user.click(within(group).getByRole('button', { name: 'Sat' }));
    // NOT on Without people; the spool duplicated, the copy removed, then moved above it.
    await user.click(within(dialog).getByRole('button', { name: 'NOT: turn Without people over' }));
    await user.click(
      within(dialog).getByRole('button', { name: 'Actions for Spool lasts until people come' }),
    );
    await user.click(await screen.findByRole('menuitem', { name: 'Duplicate' }));
    const spools = within(dialog).getAllByRole('button', {
      name: 'Remove Spool lasts until people come',
    });
    expect(spools).toHaveLength(2);
    await user.click(spools[1] as HTMLElement);
    await user.click(
      within(dialog).getByRole('button', { name: 'Actions for Spool lasts until people come' }),
    );
    await user.click(await screen.findByRole('menuitem', { name: 'Move up' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(patched()).toMatchObject({
        conditions: tree(
          [
            { type: 'spoolLasts', not: false },
            { type: 'away', not: true },
            tree([{ type: 'days', not: false, days: [6] }]),
          ],
          'or',
        ),
      }),
    );
  });
});

describe('the conditions line of a queue', () => {
  it('a plain AND reads as a list: two names a line and “+2” past them', async () => {
    const fetch = serve(['printers.view', ...PRODUCTION_VIEWS, 'presence.view']);
    renderInApp(<QueuesView />, { clock, fetch });
    const rest = await screen.findByRole('region', { name: 'The rest' });
    expect(
      await within(rest).findByText(
        'not only Barsik · someone of Barsik, Murka +2 · none of Murka',
      ),
    ).toBeInTheDocument();
  });

  it('a team reads by its name, first, and counts as one', async () => {
    const queues = QUEUES.map((one) =>
      one.id === 'rest'
        ? {
            ...one,
            teams: [EVENING],
            conditions: tree([
              { type: 'only', not: false, userIds: [BARSIK], teamIds: [EVENING.id] },
              { type: 'noneOf', not: false, userIds: [BARSIK, MURKA], teamIds: [EVENING.id] },
            ]),
          }
        : one,
    );
    const fetch = serve(
      ['printers.view', ...PRODUCTION_VIEWS, 'presence.view'],
      [PLAYER],
      [],
      queues,
    );
    renderInApp(<QueuesView />, { clock, fetch });
    const rest = await screen.findByRole('region', { name: 'The rest' });
    expect(
      await within(rest).findByText('only team Evening, Barsik · none of team Evening, Barsik +1'),
    ).toBeInTheDocument();
  });

  it('a tree with OR reads with brackets, and, or and not', async () => {
    const weekend = tree(
      [
        tree([
          { type: 'days', not: false, days: [6, 7] },
          { type: 'here', not: false },
        ]),
        tree([
          { type: 'days', not: false, days: [1, 2, 3, 4, 5] },
          { type: 'noneOf', not: true, userIds: [MURKA] },
        ]),
      ],
      'or',
    );
    const queues = QUEUES.map((one) => (one.id === 'rest' ? { ...one, conditions: weekend } : one));
    const fetch = serve(
      ['printers.view', ...PRODUCTION_VIEWS, 'presence.view'],
      [PLAYER],
      [],
      queues,
    );
    renderInApp(<QueuesView />, { clock, fetch });
    const rest = await screen.findByRole('region', { name: 'The rest' });
    expect(
      await within(rest).findByText(
        '(Sat, Sun and while someone is here) or (Mon–Fri and not none of Murka)',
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

  /** The farm with the Day queue's handle row changed, and the rows it was asked to add. */
  function withHandles(change: Partial<QueueRow>, plates?: unknown[]) {
    const base = serve(rows);
    const queues = QUEUES.map((one) =>
      one.id === 'day'
        ? { ...one, rows: one.rows.map((r) => (r.id === 'handles' ? { ...r, ...change } : r)) }
        : one,
    );
    const posted: Array<{ path: string; body: unknown }> = [];
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const path = new URL(request.url).pathname;
      if (path === `/api/locations/${CAT_ROOM}/queues`) return Response.json(queues);
      if (path === '/api/plates' && plates !== undefined) return Response.json(plates);
      if (request.method === 'POST' && path.endsWith('/rows')) {
        posted.push({ path, body: await request.json() });
        return Response.json(row('new', 1, HANDLES_X10, HANDLE), { status: 201 });
      }
      return base(input, init);
    }) as typeof globalThis.fetch;
    return { fetch, posted };
  }

  async function openCopy(user: ReturnType<typeof userEvent.setup>) {
    const day = await screen.findByRole('region', { name: 'Day' });
    await within(day).findByText('Wand handle');
    await user.click(within(day).getAllByRole('button', { name: 'Row actions' })[0] as HTMLElement);
    await user.click(screen.getByRole('menuitem', { name: 'Copy…' }));
    return screen.findByRole('dialog', { name: 'Copy «Wand handle»' });
  }

  const MATTE = '00000000-0000-4000-8000-00000000d001';
  const PINK = {
    [HANDLE]: [
      {
        roleId: 'body',
        mode: 'hex' as const,
        values: ['#ff88aa'],
        materials: ['PLA'],
        effects: [MATTE],
      },
    ],
  };

  it('copies a row with its plates, target, colours and effects, by default last in the same queue', async () => {
    const user = userEvent.setup();
    const { fetch, posted } = withHandles({ rules: PINK });
    renderInApp(<QueuesView />, { clock, fetch });
    const dialog = await openCopy(user);
    expect(
      within(dialog).getByText('The copy has its own count and prints on top of this row.'),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Add the copy' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({
      path: '/api/queues/day/rows',
      body: {
        orderId: null,
        plateIds: [HANDLES_X10],
        targets: { [HANDLE]: 66 },
        rules: PINK,
        group: { newAt: expect.any(Number) },
      },
    });
  });

  it('copies a row of an order into another queue as a row of the same order', async () => {
    const user = userEvent.setup();
    const { fetch, posted } = withHandles({ orderId: 'wands', targets: { [HANDLE]: 20 } });
    renderInApp(<QueuesView />, { clock, fetch });
    const dialog = await openCopy(user);
    expect(
      within(dialog).getByText(
        'Both rows draw on the order’s count, so the order gets no more than it needs.',
      ),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /^Day.*Queue|Queue.*Day/ }));
    await user.click(await screen.findByRole('option', { name: 'Night' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add the copy' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({
      path: '/api/queues/night/rows',
      body: { orderId: 'wands', plateIds: [HANDLES_X10], targets: { [HANDLE]: 20 } },
    });
  });

  it('leaves an archived plate out of a copy and says so', async () => {
    const user = userEvent.setup();
    const old = '00000000-0000-4000-8000-0000000000f9';
    const { fetch, posted } = withHandles({ plateIds: [old, HANDLES_X10] }, [
      { ...plate(old, 'Handles ×8', HANDLE, 8), archived: true },
      plate(HANDLES_X10, 'Handles ×10', HANDLE, 10),
      plate(CLIPS_X24, 'Clips ×24', CLIP, 24),
    ]);
    renderInApp(<QueuesView />, { clock, fetch });
    const dialog = await openCopy(user);
    expect(
      within(dialog).getByText('Archived plates are left out of the copy: Handles ×8.'),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Add the copy' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({ body: { plateIds: [HANDLES_X10] } });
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
  it.each([
    ['off', 'printers.view', true],
    ['on', 'printers.view', false],
    ['off', 'queues.rows', false],
  ] as const)(
    'with the scheduler %s and %s, the line that it is off shows: %s',
    async (mode, permission, shown) => {
      const fetch = serve([...PRODUCTION_VIEWS, permission], [PLAYER], [], QUEUES, [], (_, path) =>
        path === '/api/scheduler/mode'
          ? {
              status: 200,
              body: { mode, changedBy: null, changedAt: null, automaticAvailable: true },
            }
          : null,
      );
      renderInApp(<QueuesView />, { clock, fetch });
      await screen.findByRole('region', { name: 'Day' });
      const asked = () => fetch.calls.some((call) => call.path === '/api/scheduler/mode');
      if (permission === 'printers.view') await waitFor(() => expect(asked()).toBe(true));
      const line = /The scheduler is off/;
      const whole = 'The scheduler is off: printers start by hand.';
      if (shown) expect(await screen.findByText(whole)).toBeInTheDocument();
      else expect(screen.queryByText(line)).toBeNull();
    },
  );

  it('says nothing of the scheduler while its mode is not known', async () => {
    const fetch = serve(
      [...PRODUCTION_VIEWS, 'printers.view'],
      [PLAYER],
      [],
      QUEUES,
      [],
      (_, path) => (path === '/api/scheduler/mode' ? { status: 503, body: {} } : null),
    );
    renderInApp(<QueuesView />, { clock, fetch });
    await screen.findByRole('region', { name: 'Day' });
    expect(screen.queryByText(/The scheduler is off/)).toBeNull();
  });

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

  it('a row of an order names its nearest date, and says when the forecast misses it', async () => {
    const base = serve(['printers.view', ...PRODUCTION_VIEWS, 'queues.rows']);
    const order = {
      id: 'wands',
      name: 'Wands for the cat café',
      deadline: '2027-01-31T23:59:00.000Z',
      dates: [
        { deadline: '2026-11-25T23:59:00.000Z', quantity: 5, made: 2, covered: false, left: {} },
        { deadline: '2027-01-31T23:59:00.000Z', quantity: 9, made: 0, covered: false, left: {} },
      ],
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
      '/api/orders/forecast': [
        {
          orderId: 'wands',
          at: '2026-12-30T10:00:00.000Z',
          late: true,
          dates: [
            { deadline: '2026-11-25T23:59:00.000Z', at: '2026-11-27T10:00:00.000Z', late: true },
          ],
        },
      ],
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
    expect(
      await within(day).findByText('Nov 25 will be late: the forecast ends it Nov 27'),
    ).toBeInTheDocument();
    expect(within(day).getByText(/due Nov 25/)).toBeInTheDocument();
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

  it('Change shows the priority of a row alone in its group, and leaves it where it is', async () => {
    const user = userEvent.setup();
    const queues = QUEUES.map((one) =>
      one.id === 'day'
        ? {
            ...one,
            rows: [
              row('handles', 1, HANDLES_X10, HANDLE),
              row('clips', 2, CLIPS_X24, CLIP),
              row('more', 3, HANDLES_X10, HANDLE),
            ],
          }
        : one,
    );
    const fetch = serve(
      ['printers.view', ...PRODUCTION_VIEWS, 'queues.rows'],
      [PLAYER],
      [],
      queues,
    );
    renderInApp(<QueuesView />, { clock, fetch });
    const day = await screen.findByRole('region', { name: 'Day' });
    await within(day).findByText('Feather clip');
    await user.click(within(day).getAllByRole('button', { name: 'Row actions' })[1] as HTMLElement);
    await user.click(screen.getByRole('menuitem', { name: 'Change' }));
    const dialog = await screen.findByRole('dialog', { name: 'Print in the queue' });
    const priority = within(dialog).getByRole('button', { name: /Priority/ });
    expect(priority).toHaveTextContent('Group 2, this print alone');
    await user.click(priority);
    // A new group right before or after its own would change nothing, so neither is offered.
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual([
      'New group, first',
      'Group 1, with «Wand handle»',
      'Group 2, this print alone',
      'Group 3, with «Wand handle»',
      'New group, last',
    ]);
    await user.keyboard('{Escape}');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Print in the queue' })).toBeNull(),
    );
    expect(fetch.calls.some((call) => call.path === '/api/queue-rows/clips/place')).toBe(false);
  });

  it('Add print offers the active order that needs the plate’s part, and its count is a cap that may stay empty', async () => {
    const user = userEvent.setup();
    const base = serve(['printers.view', ...PRODUCTION_VIEWS, 'queues.rows']);
    const wands = {
      id: 'wands',
      name: 'Cat wands',
      deadline: null,
      dates: [],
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

  it('a row keeps an effect of any colour, and its line says it', async () => {
    const user = userEvent.setup();
    const MATTE = '00000000-0000-4000-8000-00000000d001';
    const base = serve(['printers.view', ...PRODUCTION_VIEWS, 'queues.rows']);
    const matteOnly = {
      roleId: 'r-handle',
      materials: null,
      mode: 'any',
      values: [],
      effects: [MATTE],
    };
    const queues = QUEUES.map((one) =>
      one.id === 'day'
        ? {
            ...one,
            rows: one.rows.map((r) =>
              r.id === 'handles' ? { ...r, rules: { [HANDLE]: [matteOnly] } } : r,
            ),
          }
        : one,
    );
    const patched: unknown[] = [];
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const path = new URL(request.url).pathname;
      if (path === '/api/filament-effects') {
        return Response.json([
          { id: MATTE, builtin: 'matte', name: null, otherNames: [], filamentIds: ['2'] },
        ]);
      }
      if (path === `/api/locations/${CAT_ROOM}/queues`) return Response.json(queues);
      if (path === '/api/queue-rows/handles' && request.method === 'PATCH') {
        patched.push(await request.json());
        return Response.json(row('handles', 1, HANDLES_X10, HANDLE));
      }
      return base(input, init);
    }) as typeof globalThis.fetch;
    renderInApp(<QueuesView />, { clock, fetch });
    const day = await screen.findByRole('region', { name: 'Day' });
    expect(await within(day).findByText('Wand handle: any · matte')).toBeVisible();
    await user.click(within(day).getAllByRole('button', { name: 'Row actions' })[0] as HTMLElement);
    await user.click(screen.getByRole('menuitem', { name: 'Change' }));
    const dialog = await screen.findByRole('dialog', { name: 'Print in the queue' });
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(patched).toEqual([expect.objectContaining({ rules: { [HANDLE]: [matteOnly] } })]),
    );
  });

  it('Change takes a row out of its order and asks how many to make', async () => {
    const user = userEvent.setup();
    const base = serve(['printers.view', ...PRODUCTION_VIEWS, 'queues.rows']);
    const wands = {
      id: 'wands',
      name: 'Cat wands',
      deadline: null,
      dates: [],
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
        body: { name: null, conditions: NIGHT_CONDITIONS, colour: 'series-7' },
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
        body: { name: null, conditions: NIGHT_CONDITIONS, colour: '#1a2b3c' },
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

describe('what a queue takes from a group first (order dates spec)', () => {
  type Pick = 'missing_part' | 'least_idle';
  const FIELD = 'What to take from a group first';

  /** The page over a farm whose queues and location hold these values. */
  function open(
    own: { queue?: Pick; location?: Pick },
    options: { queues?: Queue[]; settingRefused?: boolean } = {},
  ) {
    let refused = options.settingRefused === true;
    const suggested = nextQueueColour(QUEUES.map((one) => one.colour));
    const gifts = { ...queue('gifts', null, 'any', [], 4), name: 'Gifts', colour: suggested };
    let added = false;
    const above = own.location ?? 'missing_part';
    const levels = { farm: 'missing_part', location: own.location ?? null };
    const first = (method: string, path: string) => {
      if (path.startsWith('/api/settings/queue/')) {
        if (method === 'PUT' && refused) {
          refused = false;
          return { status: 500, body: {} };
        }
        const value = own.queue ?? above;
        return {
          status: 200,
          body: { groupPick: { value, from: 'farm', ...levels, queue: own.queue ?? null } },
        };
      }
      if (path === `/api/settings/location/${CAT_ROOM}`) {
        return { status: 200, body: { groupPick: { value: above, from: 'farm', ...levels } } };
      }
      if (method === 'POST' && path === '/api/queues') {
        added = true;
        return { status: 201, body: gifts };
      }
      if (added && path === `/api/locations/${CAT_ROOM}/queues`) {
        return { status: 200, body: [...QUEUES, gifts] };
      }
      return null;
    };
    const fetch = serve(
      ['printers.view', ...PRODUCTION_VIEWS, 'queues.manage'],
      [PLAYER],
      [],
      options.queues ?? QUEUES,
      [],
      first,
    );
    renderInApp(<QueuesView />, { clock, fetch });
    return fetch;
  }

  async function dialogOf(user: ReturnType<typeof userEvent.setup>, name: string) {
    const region = await screen.findByRole('region', { name });
    await user.click(within(region).getByRole('button', { name: 'Queue actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Name, colour and conditions' }));
    return screen.findByRole('dialog', { name: `Queue ${name}` });
  }

  const settingsSent = (fetch: ReturnType<typeof serve>) =>
    fetch.calls.filter((call) => call.method === 'PUT' && call.path.includes('/settings/queue/'));

  it('Night has less idle time of its own, and follows its location on request', async () => {
    const user = userEvent.setup();
    const fetch = open({ queue: 'least_idle' });
    const dialog = await dialogOf(user, 'Night');
    const field = await within(dialog).findByRole('radiogroup', { name: FIELD });
    expect(field).toHaveAccessibleDescription(/several rows of one order/);
    expect(within(field).getByRole('radio', { name: /Less idle time/ })).toBeChecked();
    await user.click(within(field).getByRole('radio', { name: /As in the location/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(settingsSent(fetch)).toEqual([
        { method: 'PUT', path: '/api/settings/queue/night', body: { groupPick: null } },
      ]),
    );
  });

  it('Day follows its location, says what applies there, and sends nothing unchanged', async () => {
    const user = userEvent.setup();
    const fetch = open({});
    const dialog = await dialogOf(user, 'Day');
    const inherit = await within(dialog).findByRole('radio', { name: /As in the location/ });
    expect(inherit).toBeChecked();
    expect(inherit).toHaveAccessibleName(/There now: the missing part first, as on the farm\.$/);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(settingsSent(fetch)).toEqual([]);
  });

  it('names the value the location holds itself', async () => {
    const user = userEvent.setup();
    open({ location: 'least_idle' });
    const dialog = await dialogOf(user, 'Day');
    expect(
      await within(dialog).findByRole('radio', { name: /As in the location/ }),
    ).toHaveAccessibleName(/There now: less idle time\.$/);
  });

  it('a queue another scheduler picks for has no such choice', async () => {
    const user = userEvent.setup();
    const outside = QUEUES.map((one) =>
      one.id === 'day' ? { ...one, schedulerId: 'longest-plate-first' } : one,
    );
    const fetch = open({}, { queues: outside });
    const dialog = await dialogOf(user, 'Day');
    await within(dialog).findByRole('listbox', { name: 'Colour' });
    expect(within(dialog).queryByRole('radiogroup', { name: FIELD })).toBeNull();
    expect(fetch.calls.some((call) => call.path.includes('/settings/queue/'))).toBe(false);
  });

  it('stores the choice of a new queue after it, and a failure does not add the queue twice', async () => {
    const user = userEvent.setup();
    const fetch = open({}, { settingRefused: true });
    await user.click(await screen.findByRole('button', { name: 'New queue' }));
    const dialog = await screen.findByRole('dialog', { name: 'New queue' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Gifts');
    await user.click(await within(dialog).findByRole('radio', { name: /Less idle time/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Add the queue' }));
    expect(
      await within(dialog).findByText(/The queue is added, but what it takes first was not saved/),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [post, ...more] = fetch.calls.filter((call) => call.method === 'POST');
    expect(more).toEqual([]);
    // The queue it stored already took the colour the form suggested, which stays.
    const patch = fetch.calls.find((call) => call.method === 'PATCH');
    const suggested = nextQueueColour(QUEUES.map((one) => one.colour));
    expect([post, patch]).toMatchObject([
      { body: { colour: suggested } },
      { body: { colour: suggested } },
    ]);
    expect(settingsSent(fetch)).toEqual([
      { method: 'PUT', path: '/api/settings/queue/gifts', body: { groupPick: 'least_idle' } },
      { method: 'PUT', path: '/api/settings/queue/gifts', body: { groupPick: 'least_idle' } },
    ]);
  });
});
