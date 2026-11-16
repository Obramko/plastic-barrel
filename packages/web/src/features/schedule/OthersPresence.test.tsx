import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { LocationView } from '../../app/locations.ts';
import { fakeFetch, me, TEST_NOW, visitPlan } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { PeopleView } from '../calendar/PeopleView.tsx';
import { QuickChange } from './QuickChange.tsx';

// The clock stands at Monday 26 October 2026, 23:43 UTC; the farm is on UTC.
const clock = new FakeClock(TEST_NOW);

const CAT_ROOM: LocationView = {
  id: '00000000-0000-4000-8000-0000000000a1',
  name: 'Cat room',
  timeZone: null,
  isDefault: true,
  sort: 0,
  lastVisitAt: null,
  powerSourceId: null,
};
const WHISKERS = me({ id: '00000000-0000-4000-8000-0000000000aa', username: 'whiskers' });
const PEPPER = '00000000-0000-4000-8000-0000000000ab';
/** Operates printers, but has no week, exception or change at the location yet. */
const BISCUIT = '00000000-0000-4000-8000-0000000000ac';

type Extra = (
  method: string,
  path: string,
  body: unknown,
  query: URLSearchParams,
) => { status: number; body?: unknown } | null;

function serve(who: ReturnType<typeof me>, extra: Extra = () => null) {
  return fakeFetch((method, path, body, query) => {
    const answer = extra(method, path, body, query);
    if (answer !== null) return answer;
    if (path === '/api/auth/me') return { status: 200, body: who };
    if (path === '/api/locations') return { status: 200, body: [CAT_ROOM] };
    if (path === '/api/schedules/exceptions') return { status: 200, body: [] };
    if (path === '/api/presence') {
      return {
        status: 200,
        body: [
          {
            userId: PEPPER,
            username: 'pepper',
            from: '2026-10-26T20:00:00.000Z',
            to: '2026-10-27T01:00:00.000Z',
          },
        ],
      };
    }
    if (path === '/api/presence/breaks') return { status: 200, body: [] };
    if (path === '/api/presence/changes') return { status: 200, body: [] };
    if (path === '/api/visit') {
      return {
        status: 200,
        body: {
          locations: [
            {
              location: { id: CAT_ROOM.id, name: CAT_ROOM.name },
              plan: visitPlan({
                next: {
                  canGoAt: '2026-10-26T03:00:00.000Z',
                  shouldGoAt: '2026-10-26T03:00:00.000Z',
                  printers: [],
                } as never,
              }),
            },
          ],
        },
      };
    }
    if (path === '/api/schedules/week') {
      return {
        status: 200,
        body: {
          locationId: CAT_ROOM.id,
          timeZone: 'UTC',
          from: '2026-10-26',
          to: '2026-11-01',
          hours: [],
          hoursBreaks: [],
          people: [
            {
              userId: PEPPER,
              username: 'pepper',
              weekly: [{ day: 1, from: '01:00', to: '09:00' }],
              breaks: [],
              freeHours: [],
              upcomingExceptions: 0,
              changedBy: { userId: WHISKERS.id, username: 'whiskers' },
              changedAt: '2026-10-25T12:00:00.000Z',
            },
          ],
          operators: [
            { userId: BISCUIT, username: 'biscuit' },
            { userId: PEPPER, username: 'pepper' },
            { userId: WHISKERS.id, username: 'whiskers' },
          ],
          exceptions: [],
          presence: [
            {
              userId: PEPPER,
              username: 'pepper',
              from: '2026-10-26T01:00:00.000Z',
              to: '2026-10-26T09:00:00.000Z',
            },
          ],
          breaks: [],
        },
      };
    }
    if (path === '/api/settings') {
      return {
        status: 200,
        body: {
          farm: { timeZone: 'UTC', dropInMin: 20 },
          mine: {},
          effective: { timeZone: 'UTC', dropInMin: 20 },
        },
      };
    }
    return { status: 404 };
  });
}

const reporter = me({
  ...WHISKERS,
  permissions: [...WHISKERS.permissions, 'presence.view', 'presence.report'],
});

async function pick(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(await screen.findByRole('button', { name: /Person/ }));
  await user.click(await screen.findByRole('option', { name }));
}

describe('someone else’s presence in the calendar’s People view', () => {
  it('is not offered to someone who only sees the schedules', async () => {
    const watcher = me({ ...WHISKERS, permissions: [...WHISKERS.permissions, 'presence.view'] });
    renderInApp(<PeopleView locations={[CAT_ROOM]} shown={CAT_ROOM.id} />, {
      clock,
      fetch: serve(watcher),
    });
    await screen.findByRole('region', { name: 'People and their weeks' });
    expect(screen.queryByRole('button', { name: /Person/ })).toBeNull();
  });

  it('says a change for the person picked, with their id', async () => {
    const user = userEvent.setup();
    const fetch = serve(reporter, (method, path) =>
      method === 'POST' && path === '/api/presence/changes'
        ? { status: 201, body: { ids: ['x'] } }
        : null,
    );
    renderInApp(<PeopleView locations={[CAT_ROOM]} shown={CAT_ROOM.id} />, { clock, fetch });
    await pick(user, 'pepper');
    const panel = await screen.findByRole('region', { name: 'Presence of pepper' });
    expect(await within(panel).findByText('pepper is here until 01:00')).toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: 'Leaving now' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/presence/changes',
        body: {
          kind: 'leave_at',
          locationId: CAT_ROOM.id,
          userId: PEPPER,
          at: '2026-10-26T23:43:00.000Z',
        },
      }),
    );
    expect(await within(panel).findByText('pepper left.')).toBeInTheDocument();
  });

  it('says “I’m going” for them', async () => {
    const user = userEvent.setup();
    let asked: string | null = null;
    const fetch = serve(reporter, (method, path, _body, query) => {
      if (method !== 'POST' || path !== '/api/visit/on-my-way') return null;
      asked = query.get('userId');
      return {
        status: 200,
        body: {
          onMyWay: {
            locationId: CAT_ROOM.id,
            userId: PEPPER,
            username: 'pepper',
            since: '2026-10-26T03:00:00.000Z',
            until: '2026-10-26T03:45:00.000Z',
            setBy: { userId: WHISKERS.id, username: 'whiskers' },
          },
        },
      };
    });
    renderInApp(<PeopleView locations={[CAT_ROOM]} shown={CAT_ROOM.id} />, { clock, fetch });
    await pick(user, 'pepper');
    const panel = await screen.findByRole('region', { name: 'Presence of pepper' });
    await user.click(within(panel).getByRole('button', { name: 'Is going' }));
    await waitFor(() => expect(asked).toBe(PEPPER));
  });

  it('shows who said what for them today', async () => {
    const user = userEvent.setup();
    const fetch = serve(reporter, (_method, path, _body, query) =>
      path === '/api/presence/changes' && query.get('userId') === PEPPER
        ? {
            status: 200,
            body: [
              {
                id: 'c1',
                locationId: CAT_ROOM.id,
                userId: PEPPER,
                kind: 'leave_at',
                at: '2026-10-26T23:55:00.000Z',
                saidAt: '2026-10-26T23:30:00.000Z',
                saidBy: { userId: WHISKERS.id, username: 'whiskers' },
                via: 'web',
              },
            ],
          }
        : null,
    );
    renderInApp(<PeopleView locations={[CAT_ROOM]} shown={CAT_ROOM.id} />, { clock, fetch });
    await pick(user, 'pepper');
    const panel = await screen.findByRole('region', { name: 'Presence of pepper' });
    expect(await within(panel).findByText('Leaving at 23:55')).toBeInTheDocument();
    expect(within(panel).getByText('said by whiskers at 23:30')).toBeInTheDocument();
  });

  it('offers their week and exceptions to someone who manages presence', async () => {
    const user = userEvent.setup();
    const manager = me({
      ...WHISKERS,
      permissions: [...WHISKERS.permissions, 'presence.manage'],
    });
    renderInApp(<PeopleView locations={[CAT_ROOM]} shown={CAT_ROOM.id} />, {
      clock,
      fetch: serve(manager),
    });
    await pick(user, 'pepper');
    const panel = await screen.findByRole('region', { name: 'Presence of pepper' });
    expect(within(panel).getByRole('button', { name: 'Change pepper’s week' })).toBeInTheDocument();
    expect(within(panel).getByText(/changed by whiskers/)).toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'Add exception' })).toBeInTheDocument();
    // Without presence.report the buttons that say what they do now are not there.
    expect(within(panel).queryByRole('button', { name: 'Leaving now' })).toBeNull();
  });
});

describe('a first week for someone who has none', () => {
  it('opens an empty week for them and saves it under their id', async () => {
    const user = userEvent.setup();
    const manager = me({
      ...WHISKERS,
      permissions: [...WHISKERS.permissions, 'presence.manage'],
    });
    const fetch = serve(manager, (method, path, body) =>
      method === 'PUT' && path.startsWith('/api/schedules/users/')
        ? {
            status: 200,
            body: { ...(body as object), changedBy: null, changedAt: null },
          }
        : null,
    );
    renderInApp(<PeopleView locations={[CAT_ROOM]} shown={CAT_ROOM.id} />, { clock, fetch });
    // Biscuit is not among the people who work here, so the list has no row to change.
    const people = await screen.findByRole('region', { name: 'People and their weeks' });
    expect(within(people).queryByText('biscuit')).toBeNull();
    await pick(user, 'biscuit');
    const panel = await screen.findByRole('region', { name: 'Presence of biscuit' });
    expect(within(panel).getByText('No weekly hours')).toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: 'Change biscuit’s week' }));
    const dialog = await screen.findByRole('dialog', { name: 'biscuit’s week' });
    await user.click(within(dialog).getByRole('button', { name: 'Add hours on Friday' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual(
        expect.objectContaining({
          method: 'PUT',
          path: `/api/schedules/users/${BISCUIT}/${CAT_ROOM.id}`,
          body: { weekly: [expect.objectContaining({ day: 5 })], breaks: [], freeHours: [] },
        }),
      ),
    );
  });
});

describe('giving someone a week (presence calendar spec 7.3)', () => {
  it('offers everyone who operates printers, and saves the week under their id', async () => {
    const user = userEvent.setup();
    const manager = me({
      ...WHISKERS,
      permissions: [...WHISKERS.permissions, 'presence.manage'],
    });
    const fetch = serve(manager, (method, path, body) =>
      method === 'PUT' && path.startsWith('/api/schedules/users/')
        ? { status: 200, body: { ...(body as object), changedBy: null, changedAt: null } }
        : null,
    );
    renderInApp(<PeopleView locations={[CAT_ROOM]} shown={CAT_ROOM.id} />, { clock, fetch });
    await user.click(await screen.findByRole('button', { name: 'Give someone a week…' }));
    const picker = await screen.findByRole('dialog', { name: 'Give someone a week' });
    await user.click(within(picker).getByRole('button', { name: /Person/ }));
    await user.click(await screen.findByRole('option', { name: 'biscuit' }));
    await user.click(within(picker).getByRole('button', { name: 'Change their week…' }));
    const dialog = await screen.findByRole('dialog', { name: 'biscuit’s week' });
    await user.click(within(dialog).getByRole('button', { name: 'Add hours on Friday' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual(
        expect.objectContaining({
          method: 'PUT',
          path: `/api/schedules/users/${BISCUIT}/${CAT_ROOM.id}`,
        }),
      ),
    );
  });
});

describe('your own presence said by someone else', () => {
  it('shows who said it for you', async () => {
    const pepper = me({ id: PEPPER, username: 'pepper' });
    const fetch = serve(pepper, (_method, path) =>
      path === '/api/presence/changes'
        ? {
            status: 200,
            body: [
              {
                id: 'c1',
                locationId: CAT_ROOM.id,
                userId: PEPPER,
                kind: 'not_coming',
                from: '2026-10-27T00:00:00.000Z',
                to: '2026-10-28T00:00:00.000Z',
                saidAt: '2026-10-26T02:30:00.000Z',
                saidBy: { userId: WHISKERS.id, username: 'whiskers' },
                via: 'web',
              },
            ],
          }
        : null,
    );
    renderInApp(<QuickChange locationId={CAT_ROOM.id} zone="UTC" />, { clock, fetch });
    expect(
      await screen.findByText(/^whiskers said for you: Not coming Tue.* 00:00 – Wed.* 00:00$/),
    ).toBeInTheDocument();
  });
});
