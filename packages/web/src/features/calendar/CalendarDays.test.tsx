import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import {
  ATTIC,
  BARSIK,
  calendarAnswer,
  MURKA,
  MURKA_OFF,
  TOWER,
  TOWER_CLOSED,
} from '../../test/calendar.ts';
import { loadedDialog } from '../../test/dialogs.ts';
import { fakeFetch, me, TEST_NOW } from '../../test/fixtures.ts';
import { hourRange } from './WeekView.tsx';

// The clock stands at Monday 26 October 2026, 23:43 UTC. The cat farm of `test/calendar.ts`.

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const FORECAST = {
  locations: [
    {
      locationId: TOWER.id,
      visits: [
        {
          locationId: TOWER.id,
          opensAt: '2026-10-26T15:20:00.000Z',
          at: '2026-10-26T15:20:00.000Z',
          windowEndsAt: null,
          userIds: [MURKA, BARSIK],
          printers: [1, 2, 3].map((n) => ({
            printerId: `p${n}`,
            readyAt: '2026-10-26T15:20:00.000Z',
            action: 'clear',
            doneAt: '2026-10-26T15:30:00.000Z',
            likelyNext: null,
          })),
        },
        {
          locationId: TOWER.id,
          opensAt: '2026-10-26T17:50:00.000Z',
          at: '2026-10-26T17:50:00.000Z',
          windowEndsAt: null,
          userIds: [BARSIK],
          printers: [],
        },
      ],
    },
  ],
  advice: {},
  onHold: [],
  computedAt: '2026-10-26T12:00:00.000Z',
};

const OPERATE = ['printers.view', 'printers.operate', 'presence.view'];
/** Murka, who may change her own day only. */
const MURKA_ME = me({ id: MURKA, username: 'murka', permissions: OPERATE });
const MANAGER = me({ permissions: [...OPERATE, 'presence.manage'] });

function serve(who: ReturnType<typeof me>) {
  return fakeFetch((method, path, body, query) => {
    if (path === '/api/auth/me') return { status: 200, body: who };
    if (path === '/api/locations') return { status: 200, body: [TOWER, ATTIC] };
    if (path === '/api/presence/calendar') return calendarAnswer(query);
    if (path === '/api/visits/forecast') return { status: 200, body: FORECAST };
    if (method === 'POST' && path === '/api/schedules/exceptions') {
      return { status: 201, body: { id: 'new', ...(body as object) } };
    }
    if (method === 'DELETE' && path.startsWith('/api/schedules/exceptions/')) {
      return { status: 204 };
    }
    if (path === '/api/printers' || path === '/api/places') return { status: 200, body: [] };
    return { status: 404, body: { error: 'Not here' } };
  });
}

function renderAt(path: string, who: ReturnType<typeof me>) {
  const fetch = serve(who);
  render(
    <App
      fetch={fetch}
      history={createMemoryHistory({ initialEntries: [path] })}
      clock={new FakeClock(TEST_NOW)}
    />,
  );
  return fetch;
}

const tower = `/calendar?location=${TOWER.id}`;

describe('the month', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
    localStorage.clear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('sums up each day in its cell: people by arrival, who is away and a closed day', async () => {
    renderAt(tower, MURKA_ME);
    const friday = await screen.findByRole('button', { name: /^Friday, October 30:/ });
    expect(friday).toHaveAccessibleName(
      'Friday, October 30: Cat tower closed, barsik 14:00–20:00, murka day off',
    );
    expect(within(friday).getByText('14–20…22')).toBeVisible();
    expect(within(friday).getByText('day off')).toBeVisible();
    expect(within(friday).getByText('closed')).toBeVisible();
    const monday = screen.getByRole('button', { name: /^Monday, October 26:/ });
    const names = within(monday)
      .getAllByText(/^(murka|barsik)$/)
      .map((element) => element.textContent);
    expect(names).toEqual(['murka', 'barsik']);
    // Murka's lunch does not split her day in the cell; the staffed hours read the same.
    expect(within(monday).getAllByText('9–18')).toHaveLength(2);
    expect(within(monday).getByText('2 visits from 15:20')).toBeVisible();
  });

  it('with every location, heads each location in the cell', async () => {
    renderAt('/calendar', MURKA_ME);
    const tuesday = await screen.findByRole('button', { name: /^Tuesday, October 27:/ });
    expect(within(tuesday).getByText('Cat tower')).toBeVisible();
    expect(within(tuesday).getByText('Attic')).toBeVisible();
    expect(within(tuesday).getByText('10–19')).toBeVisible();
  });

  it('opens the day with hours, breaks, a flexible end, what was said and the visits', async () => {
    const user = userEvent.setup();
    renderAt(tower, MURKA_ME);
    await user.click(await screen.findByRole('button', { name: /^Monday, October 26:/ }));
    const day = await screen.findByRole('dialog', { name: 'October 26, Monday' });
    expect(within(day).getByText('09:00–18:00, break 13:00–14:00')).toBeVisible();
    expect(within(day).getByText('14:00–21:00')).toBeVisible();
    expect(within(day).getByText('Staffed hours 09:00–18:00')).toBeVisible();
    expect(within(day).getByText('Planned visits')).toBeVisible();
    expect(within(day).getByText('murka, barsik · 3 printers')).toBeVisible();
    // Murka changes her own day only; nobody's staffed hours, nobody added.
    expect(within(day).getByRole('button', { name: 'Change the day: murka' })).toBeVisible();
    expect(within(day).queryByRole('button', { name: 'Change the day: barsik' })).toBeNull();
    expect(within(day).queryByRole('button', { name: 'Change the staffed hours' })).toBeNull();
    expect(within(day).queryByRole('button', { name: /Add a person/ })).toBeNull();
  });

  it('shows no visits to someone who may not see printers, and asks for none', async () => {
    const fetch = renderAt(tower, me({ permissions: ['presence.view'] }));
    await screen.findByRole('button', { name: /^Monday, October 26:/ });
    expect(screen.queryByText(/visits from/)).toBeNull();
    expect(fetch.calls.some((call) => call.path === '/api/visits/forecast')).toBe(false);
  });
});

describe('changing a day', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
    localStorage.clear();
  });
  afterEach(() => vi.unstubAllGlobals());

  async function openDay(user: ReturnType<typeof userEvent.setup>, cell: RegExp, title: string) {
    await user.click(await screen.findByRole('button', { name: cell }));
    return await screen.findByRole('dialog', { name: title });
  }

  it('a day off is one press; the menu says what was said for that date', async () => {
    const user = userEvent.setup();
    const fetch = renderAt(tower, MANAGER);
    const day = await openDay(user, /^Monday, October 26:/, 'October 26, Monday');
    await user.click(within(day).getByRole('button', { name: 'Change the day: barsik' }));
    expect(
      await screen.findByText('barsik said on Oct 26: until 21:00. That stays in force.'),
    ).toBeVisible();
    await user.click(screen.getByRole('menuitem', { name: 'Day off on this day' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/schedules/exceptions',
        body: { locationId: TOWER.id, userId: BARSIK, date: '2026-10-26', kind: 'off' },
      }),
    );
    // The calendar and the forecast are read again.
    await waitFor(() =>
      expect(fetch.calls.filter((call) => call.path === '/api/visits/forecast').length).toBe(2),
    );
  });

  it('other hours take the place of the week that day, with a flexible end', async () => {
    const user = userEvent.setup();
    const fetch = renderAt(tower, MANAGER);
    const day = await openDay(user, /^Wednesday, October 28:/, 'October 28, Wednesday');
    await user.click(within(day).getByRole('button', { name: 'Change the day: murka' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Other hours on this day…' }));
    const dialog = await loadedDialog('murka on this day');
    const field = (name: RegExp) => within(dialog).getByRole('textbox', { name });
    await user.clear(field(/^From/));
    await user.type(field(/^From/), '10');
    await user.clear(field(/^Until/));
    await user.type(field(/^Until/), '16');
    await user.type(field(/^Maybe until/), '18.30');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/schedules/exceptions',
        body: {
          locationId: TOWER.id,
          userId: MURKA,
          date: '2026-10-28',
          kind: 'present',
          from: '10:00',
          to: '16:00',
          latest: '18:30',
          instead: true,
        },
      }),
    );
  });

  it('“As scheduled” and “Open” remove the exceptions; a said “not coming” has no control', async () => {
    const user = userEvent.setup();
    const fetch = renderAt(tower, MANAGER);
    const friday = await openDay(user, /^Friday, October 30:/, 'October 30, Friday');
    await user.click(within(friday).getByRole('button', { name: 'As scheduled' }));
    await user.click(within(friday).getByRole('button', { name: 'Open' }));
    await waitFor(() =>
      expect(fetch.calls.filter((call) => call.method === 'DELETE').map((c) => c.path)).toEqual([
        `/api/schedules/exceptions/${MURKA_OFF}`,
        `/api/schedules/exceptions/${TOWER_CLOSED}`,
      ]),
    );
    await user.keyboard('{Escape}');
    const wednesday = await openDay(user, /^Wednesday, October 28:/, 'October 28, Wednesday');
    expect(within(wednesday).getByText(/^not coming, said by barsik on/)).toBeVisible();
    expect(within(wednesday).queryByRole('button', { name: 'Change the day: barsik' })).toBeNull();
  });

  it('adds a person on a date from everyone who operates printers', async () => {
    const user = userEvent.setup();
    const fetch = renderAt(tower, MANAGER);
    const day = await openDay(user, /^Tuesday, October 27:/, 'October 27, Tuesday');
    await user.click(within(day).getByRole('button', { name: 'Add a person on this day…' }));
    const dialog = await loadedDialog('Add a person on this day');
    await user.click(within(dialog).getByRole('button', { name: /Person/ }));
    expect(screen.queryByRole('option', { name: 'murka' })).toBeNull();
    await user.click(await screen.findByRole('option', { name: 'tihon' }));
    await user.type(within(dialog).getByRole('textbox', { name: /^From/ }), '12');
    await user.type(within(dialog).getByRole('textbox', { name: /^Until/ }), '15');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual(
        expect.objectContaining({
          method: 'POST',
          body: expect.objectContaining({ date: '2026-10-27', from: '12:00', to: '15:00' }),
        }),
      ),
    );
  });

  it('past dates have no controls', async () => {
    const user = userEvent.setup();
    renderAt(tower, MANAGER);
    const day = await openDay(user, /^Monday, October 19:/, 'October 19, Monday');
    expect(within(day).queryByRole('button', { name: /^Change/ })).toBeNull();
    expect(within(day).queryByRole('button', { name: /Add a person/ })).toBeNull();
  });
});

describe('the week', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
    localStorage.clear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('shows the hours of the week, at least 08:00 to 20:00', () => {
    const day = (from: number, to: number, latest?: number) => ({
      date: '2026-10-26',
      visits: [],
      locations: [
        {
          locationId: 'a',
          name: 'A',
          zone: 'UTC',
          date: '2026-10-26',
          staffed: [],
          closed: false,
          exceptionId: null,
          people: [
            {
              userId: 'u',
              name: 'u',
              colour: '',
              locationId: 'a',
              locationName: 'A',
              pieces: [{ from, to }],
              breaks: [],
              ...(latest === undefined ? {} : { latest }),
              away: null,
              exceptionId: null,
              changes: [],
            },
          ],
        },
      ],
    });
    expect(hourRange([day(600, 900)])).toEqual([8, 20]);
    expect(hourRange([day(390, 1200, 1320)])).toEqual([5, 23]);
  });

  it('draws a block per person, heads each day with who is away, and visits across it', async () => {
    renderAt(`${tower}&view=week`, MURKA_ME);
    // One block a day for Murka, on the five weekdays but Friday, her day off.
    expect(await screen.findAllByRole('button', { name: 'murka: 09:00–18:00' })).toHaveLength(4);
    expect(screen.getByRole('button', { name: 'barsik: 14:00–21:00' })).toBeVisible();
    const friday = screen.getByRole('button', { name: 'Open October 30, Friday' });
    expect(within(friday).getByText('closed')).toBeVisible();
    expect(within(friday).getByText('murka')).toHaveClass('line-through');
    expect(screen.getByRole('img', { name: /Planned visit at 15:20/ })).toBeVisible();
  });

  it('with every location, names the location in the block', async () => {
    renderAt('/calendar?view=week', MURKA_ME);
    expect(
      await screen.findAllByRole('button', { name: 'ryzhyk, Attic: 10:00–19:00' }),
    ).toHaveLength(2);
  });
});

describe('on a phone', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
    localStorage.clear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('shows dots in the grid and the chosen day under it, today first', async () => {
    const user = userEvent.setup();
    renderAt(tower, MURKA_ME);
    expect(await screen.findByRole('heading', { name: 'October 26, Monday' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: /^Friday, October 30:/ }));
    expect(await screen.findByRole('heading', { name: 'October 30, Friday' })).toBeVisible();
    expect(screen.getByText('The farm is closed: no staffed hours.')).toBeVisible();
  });
});
