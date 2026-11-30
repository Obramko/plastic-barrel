import { FakeClock } from '@plastic-barrel/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { LocationView } from '../../app/locations.ts';
import { fakeFetch, me, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { PeopleView } from '../calendar/PeopleView.tsx';
import { MySchedulePanel } from './MySchedulePanel.tsx';
import { QuickChange } from './QuickChange.tsx';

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
const ATTIC: LocationView = {
  ...CAT_ROOM,
  id: '00000000-0000-4000-8000-0000000000a2',
  name: 'Attic',
  isDefault: false,
  timeZone: 'Europe/London',
};
const TABBY = me({ id: '00000000-0000-4000-8000-0000000000aa', username: 'tabby' });
const PEPPER = '00000000-0000-4000-8000-0000000000ab';

function serve(
  who = TABBY,
  extra: (method: string, path: string, body: unknown) => unknown = () => null,
) {
  return fakeFetch((method, path, body) => {
    const answer = extra(method, path, body);
    if (answer !== null && answer !== undefined)
      return answer as { status: number; body?: unknown };
    if (path === '/api/auth/me') return { status: 200, body: who };
    if (path === '/api/locations') return { status: 200, body: [CAT_ROOM, ATTIC] };
    if (path.startsWith('/api/schedules/me/')) {
      return { status: 200, body: { weekly: [], breaks: [] } };
    }
    if (path === '/api/schedules/exceptions') return { status: 200, body: [] };
    if (path === '/api/presence') return { status: 200, body: [] };
    if (path === '/api/schedules/week') {
      return {
        status: 200,
        body: {
          locationId: CAT_ROOM.id,
          timeZone: 'UTC',
          from: '2026-10-26',
          to: '2026-11-01',
          hours: [{ day: 1, from: '08:00', to: '18:00' }],
          hoursBreaks: [],
          people: [
            {
              userId: TABBY.id,
              username: 'tabby',
              weekly: [{ day: 1, from: '13:00', to: '21:30' }],
              breaks: [{ days: [1], from: '17:00', to: '17:30' }],
              upcomingExceptions: 2,
            },
            {
              userId: PEPPER,
              username: 'pepper',
              weekly: [],
              breaks: [],
              upcomingExceptions: 0,
            },
          ],
          exceptions: [],
          presence: [
            {
              userId: TABBY.id,
              username: 'tabby',
              from: '2026-10-26T13:00:00.000Z',
              to: '2026-10-26T21:30:00.000Z',
            },
          ],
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

describe('my week', () => {
  it('saves my schedule for the chosen location', async () => {
    const user = userEvent.setup();
    const fetch = serve(TABBY, (method, path, body) =>
      method === 'PUT' && path.startsWith('/api/schedules/me/') ? { status: 200, body } : null,
    );
    renderInApp(<MySchedulePanel />, { clock, fetch });
    await user.click(await screen.findByRole('radio', { name: 'Attic' }));
    await user.click(await screen.findByRole('radio', { name: 'Rows' }));
    await user.click(await screen.findByRole('button', { name: 'Add hours on Friday' }));
    fireEvent.change(screen.getByLabelText('Friday, stretch 1, from'), {
      target: { value: '22:00' },
    });
    fireEvent.change(screen.getByLabelText('Friday, stretch 1, to'), {
      target: { value: '00:30' },
    });
    expect(screen.getByText('until the next day')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: `/api/schedules/me/${ATTIC.id}`,
        body: { weekly: [{ day: 5, from: '22:00', to: '00:30' }], breaks: [] },
      }),
    );
  });

  it('adds a break on the days with hours and saves it with the week', async () => {
    const user = userEvent.setup();
    const fetch = serve(TABBY, (method, path, body) =>
      method === 'PUT' && path.startsWith('/api/schedules/me/') ? { status: 200, body } : null,
    );
    renderInApp(<MySchedulePanel />, { clock, fetch });
    await user.click(await screen.findByRole('radio', { name: 'Rows' }));
    await user.click(await screen.findByRole('button', { name: 'Add hours on Monday' }));
    await user.click(screen.getByRole('button', { name: 'Copy Monday to every day' }));
    await user.click(screen.getByRole('button', { name: 'Add a break' }));
    const days = screen.getByRole('group', { name: 'Days of break 1' });
    expect(within(days).getByRole('button', { name: 'Sunday' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.click(within(days).getByRole('button', { name: 'Saturday' }));
    await user.click(within(days).getByRole('button', { name: 'Sunday' }));
    fireEvent.change(screen.getByLabelText('Break 1, from'), { target: { value: '12.40' } });
    fireEvent.change(screen.getByLabelText('Break 1, to'), { target: { value: '13:40' } });
    await user.click(screen.getByRole('radio', { name: 'Tracks' }));
    expect(
      screen.getByRole('button', { name: /Monday: 09:00–17:00, break 12:40–13:40/ }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual(
        expect.objectContaining({
          method: 'PUT',
          body: expect.objectContaining({
            breaks: [{ days: [1, 2, 3, 4, 5], from: '12:40', to: '13:40' }],
          }),
        }),
      ),
    );
  });

  it('says so under a break that ends before it starts', async () => {
    const user = userEvent.setup();
    renderInApp(<MySchedulePanel />, { clock, fetch: serve() });
    await user.click(await screen.findByRole('button', { name: 'Add a break' }));
    fireEvent.change(screen.getByLabelText('Break 1, to'), { target: { value: '11:00' } });
    expect(
      screen.getByText('A break must end after it starts, on the same day.'),
    ).toBeInTheDocument();
  });

  it('does not show a week it could not read as an empty one', async () => {
    renderInApp(<MySchedulePanel />, {
      clock,
      fetch: serve(TABBY, (_method, path) =>
        path.startsWith('/api/schedules/me/') ? { status: 500 } : null,
      ),
    });
    expect(await screen.findByText('Could not load your schedule.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('opens a day of the tracks for its hours', async () => {
    const user = userEvent.setup();
    renderInApp(<MySchedulePanel />, { clock, fetch: serve() });
    await user.click(await screen.findByRole('radio', { name: 'Tracks' }));
    await user.click(await screen.findByRole('button', { name: /Monday: not here/ }));
    expect(await screen.findByRole('dialog', { name: 'Monday' })).toBeInTheDocument();
  });
});

describe('exceptions', () => {
  it('keeps an exception whose new date the server refuses', async () => {
    const user = userEvent.setup();
    const row = {
      id: '00000000-0000-4000-8000-0000000000d9',
      locationId: CAT_ROOM.id,
      userId: TABBY.id,
      date: '2026-11-07',
      kind: 'off',
      from: null,
      to: null,
    };
    const fetch = serve(TABBY, (method, path) => {
      if (path === '/api/schedules/exceptions' && method === 'GET')
        return { status: 200, body: [row] };
      if (path === '/api/schedules/exceptions' && method === 'POST') {
        return { status: 400, body: { code: 'invalid_request', error: 'no' } };
      }
      return null;
    });
    renderInApp(<MySchedulePanel />, { clock, fetch });
    await user.click(await screen.findByRole('button', { name: /Change the exception on/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Change exception' });
    fireEvent.change(within(dialog).getByLabelText(/Date/), { target: { value: '2026-11-08' } });
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await within(dialog).findByRole('alert');
    expect(fetch.calls.some((call) => call.method === 'DELETE')).toBe(false);
  });
});

describe('quick changes', () => {
  it('says you are on a break, and until when, during one of your breaks', async () => {
    const fetch = serve(TABBY, (method, path) =>
      method === 'GET' && path === '/api/presence/breaks'
        ? {
            status: 200,
            body: [
              {
                userId: TABBY.id,
                username: 'tabby',
                from: '2026-10-26T23:30:00.000Z',
                to: '2026-10-27T00:10:00.000Z',
              },
            ],
          }
        : null,
    );
    renderInApp(<QuickChange locationId={CAT_ROOM.id} zone="UTC" />, { clock, fetch });
    expect(await screen.findByText('You are on a break until 00:10')).toBeInTheDocument();
    expect(screen.queryByText(/You are here/)).not.toBeInTheDocument();
  });

  it('posts stay_until with the typed time', async () => {
    const user = userEvent.setup();
    const fetch = serve(TABBY, (method, path) =>
      method === 'POST' && path === '/api/presence/changes'
        ? { status: 201, body: { ids: ['x'] } }
        : null,
    );
    renderInApp(<QuickChange locationId={CAT_ROOM.id} zone="UTC" />, { clock, fetch });
    await user.click(await screen.findByRole('button', { name: 'Staying until…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Staying until' });
    const until = within(dialog).getByRole('textbox', { name: /Until/ });
    await user.clear(until);
    await user.type(until, '23:55');
    await user.click(within(dialog).getByRole('button', { name: 'Announce' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/presence/changes',
        body: { kind: 'stay_until', locationId: CAT_ROOM.id, until: '2026-10-26T23:55:00.000Z' },
      }),
    );
  });

  it('takes a time typed with a phone’s number keys, which have no colon', async () => {
    const user = userEvent.setup();
    const fetch = serve(TABBY, (method, path) =>
      method === 'POST' && path === '/api/presence/changes'
        ? { status: 201, body: { ids: ['x'] } }
        : null,
    );
    renderInApp(<QuickChange locationId={CAT_ROOM.id} zone="UTC" />, { clock, fetch });
    await user.click(await screen.findByRole('button', { name: 'Staying until…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Staying until' });
    const until = within(dialog).getByRole('textbox', { name: /Until/ });
    await user.clear(until);
    await user.type(until, '23.55');
    await user.tab();
    expect(until).toHaveValue('23:55');
    await user.click(within(dialog).getByRole('button', { name: 'Announce' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/presence/changes',
        body: { kind: 'stay_until', locationId: CAT_ROOM.id, until: '2026-10-26T23:55:00.000Z' },
      }),
    );
  });

  it('takes an hour alone as the full hour, tomorrow when it has passed today', async () => {
    const user = userEvent.setup();
    const fetch = serve(TABBY, (method, path) =>
      method === 'POST' && path === '/api/presence/changes'
        ? { status: 201, body: { ids: ['x'] } }
        : null,
    );
    renderInApp(<QuickChange locationId={CAT_ROOM.id} zone="UTC" />, { clock, fetch });
    await user.click(await screen.findByRole('button', { name: 'Staying until…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Staying until' });
    const until = within(dialog).getByRole('textbox', { name: /Until/ });
    await user.clear(until);
    await user.type(until, '23{Enter}');
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/presence/changes',
        body: { kind: 'stay_until', locationId: CAT_ROOM.id, until: '2026-10-27T23:00:00.000Z' },
      }),
    );
  });

  it('a break is not_coming from now to the typed time', async () => {
    const user = userEvent.setup();
    const fetch = serve(TABBY, (method, path) =>
      method === 'POST' && path === '/api/presence/changes'
        ? { status: 201, body: { ids: ['x'] } }
        : null,
    );
    renderInApp(<QuickChange locationId={CAT_ROOM.id} zone="UTC" />, { clock, fetch });
    await user.click(await screen.findByRole('button', { name: 'Break until…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Break until' });
    const until = within(dialog).getByRole('textbox', { name: /Back at/ });
    await user.type(until, '0.30');
    await user.click(within(dialog).getByRole('button', { name: 'Announce' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/presence/changes',
        body: {
          kind: 'not_coming',
          locationId: CAT_ROOM.id,
          from: TEST_NOW.toISOString(),
          to: '2026-10-27T00:30:00.000Z',
        },
      }),
    );
    expect(await screen.findByText('You are on a break until 00:30.')).toBeInTheDocument();
  });

  it('a drop-in waits until the person says how long, then plans that long', async () => {
    const user = userEvent.setup();
    const fetch = serve(TABBY, (method, path) =>
      method === 'POST' && path === '/api/presence/changes'
        ? { status: 201, body: { ids: ['x'] } }
        : null,
    );
    renderInApp(<QuickChange locationId={CAT_ROOM.id} zone="UTC" />, { clock, fetch });
    await user.click(await screen.findByRole('button', { name: 'Dropping by…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Dropping by' });
    await user.type(within(dialog).getByRole('textbox', { name: /Starting at/ }), '20.00');
    const howLong = within(dialog).getByRole('radiogroup', { name: /For how long/ });
    expect(within(howLong).queryByRole('radio', { checked: true })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Announce' }));
    expect(await within(dialog).findByText('Choose for how long you drop by.')).toBeInTheDocument();
    expect(fetch.calls.some((call) => call.method === 'POST')).toBe(false);
    await user.click(within(howLong).getByRole('radio', { name: '30 min' }));
    await user.click(within(dialog).getByRole('button', { name: 'Announce' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/presence/changes',
        body: {
          kind: 'coming',
          locationId: CAT_ROOM.id,
          from: '2026-10-27T20:00:00.000Z',
          to: '2026-10-27T20:30:00.000Z',
        },
      }),
    );
  });

  it('a drop-in may name its end instead, and go back to minutes', async () => {
    const user = userEvent.setup();
    const fetch = serve(TABBY, (method, path) =>
      method === 'POST' && path === '/api/presence/changes'
        ? { status: 201, body: { ids: ['x'] } }
        : null,
    );
    renderInApp(<QuickChange locationId={CAT_ROOM.id} zone="UTC" />, { clock, fetch });
    await user.click(await screen.findByRole('button', { name: 'Dropping by…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Dropping by' });
    await user.click(within(dialog).getByRole('radio', { name: 'Until…' }));
    expect(within(dialog).queryByRole('radiogroup', { name: /For how long/ })).toBeNull();
    expect(within(dialog).getByText('The farm’s usual drop-in is 20 minutes.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'By minutes' }));
    expect(within(dialog).queryByRole('textbox', { name: /^Until/ })).toBeNull();
    await user.click(within(dialog).getByRole('radio', { name: 'Until…' }));
    // It is 23:43: 23:50 is tonight, and 00:20 ends after midnight, half an hour later.
    await user.type(within(dialog).getByRole('textbox', { name: /Starting at/ }), '23.50');
    await user.type(within(dialog).getByRole('textbox', { name: /^Until/ }), '0.20');
    await user.click(within(dialog).getByRole('button', { name: 'Announce' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/presence/changes',
        body: {
          kind: 'coming',
          locationId: CAT_ROOM.id,
          from: '2026-10-26T23:50:00.000Z',
          to: '2026-10-27T00:20:00.000Z',
        },
      }),
    );
  });
});

describe('the calendar’s People view', () => {
  it('shows everyone’s week without ways to change it to someone with presence.view only', async () => {
    const watcher = me({ ...TABBY, permissions: [...TABBY.permissions, 'presence.view'] });
    renderInApp(<PeopleView locations={[CAT_ROOM]} shown={CAT_ROOM.id} />, {
      clock,
      fetch: serve(watcher),
    });
    const people = await screen.findByRole('region', { name: 'People and their weeks' });
    expect(await within(people).findByText('tabby')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Change .*week$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Nobody tomorrow/ })).toBeNull();
  });

  it('lists the working hours and each person’s week, with ways to change them', async () => {
    const manager = me({
      ...TABBY,
      permissions: [...TABBY.permissions, 'presence.manage', 'locations.manage'],
    });
    renderInApp(<PeopleView locations={[CAT_ROOM]} shown={CAT_ROOM.id} />, {
      clock,
      fetch: serve(manager),
    });
    const people = await screen.findByRole('region', { name: 'People and their weeks' });
    expect(await within(people).findByText('tabby')).toBeInTheDocument();
    expect(within(people).getByText('Mon 13:00–21:30 · break Mon 17:00–17:30')).toBeInTheDocument();
    expect(within(people).getByText('Mon 08:00–18:00')).toBeInTheDocument();
    expect(
      within(people).getByRole('button', { name: 'Change the working hours: Cat room' }),
    ).toBeInTheDocument();
    expect(within(people).getByRole('button', { name: 'Change tabby’s week' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Nobody tomorrow/ })).toBeInTheDocument();
  });
});

describe('the question until when (shift-end spec 8.1)', () => {
  const QUESTION = {
    id: '00000000-0000-4000-8000-0000000000c1',
    kind: 'shift_end',
    location: { id: CAT_ROOM.id, name: 'Cat room' },
    severalLocations: false,
    timeZone: 'UTC',
    earliestEnd: '2026-10-26T23:50:00.000Z',
    latestEnd: '2026-10-27T03:00:00.000Z',
    choices: [
      { until: '2026-10-26T23:50:00.000Z', printers: [] },
      { until: '2026-10-27T00:40:00.000Z', printers: [{ id: 'm', name: 'Mittens' }] },
    ],
    askedAt: '2026-10-26T23:40:00.000Z',
    asks: 1,
    answer: null,
    answeredAt: null,
    answeredVia: null,
    answeredUntil: null,
  };

  function asking(question: object = QUESTION) {
    return serve(TABBY, (method, path) => {
      if (method === 'GET' && path === '/api/presence/shift-end') {
        return { status: 200, body: { questions: [question] } };
      }
      if (method === 'POST' && path === '/api/presence/shift-end/answer') return { status: 204 };
      return null;
    });
  }

  it('offers the times and answers with the time pressed', async () => {
    const user = userEvent.setup();
    const fetch = asking();
    renderInApp(<QuickChange locationId={CAT_ROOM.id} zone="UTC" />, { clock, fetch });
    expect(await screen.findByText('Until when are you staying today?')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Until 23:50' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Until 00:40, clears Mittens' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/presence/shift-end/answer',
        body: { locationId: CAT_ROOM.id, answer: 'time', until: '2026-10-27T00:40:00.000Z' },
      }),
    );
  });

  it('answers Don’t ask today and Don’t know yet', async () => {
    const user = userEvent.setup();
    const fetch = asking();
    renderInApp(<QuickChange locationId={CAT_ROOM.id} zone="UTC" />, { clock, fetch });
    await user.click(await screen.findByRole('button', { name: 'Don’t ask today' }));
    await user.click(screen.getByRole('button', { name: 'Don’t know yet' }));
    await waitFor(() =>
      expect(fetch.calls.filter((call) => call.path === '/api/presence/shift-end/answer')).toEqual([
        {
          method: 'POST',
          path: '/api/presence/shift-end/answer',
          body: { locationId: CAT_ROOM.id, answer: 'stop_today' },
        },
        {
          method: 'POST',
          path: '/api/presence/shift-end/answer',
          body: { locationId: CAT_ROOM.id, answer: 'unknown' },
        },
      ]),
    );
  });

  it('Other time… answers with the typed time, tomorrow once it has passed today', async () => {
    const user = userEvent.setup();
    const fetch = asking();
    renderInApp(<QuickChange locationId={CAT_ROOM.id} zone="UTC" />, { clock, fetch });
    await user.click(await screen.findByRole('button', { name: 'Other time…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Staying until' });
    await user.type(within(dialog).getByRole('textbox', { name: /Until/ }), '01:15');
    await user.click(within(dialog).getByRole('button', { name: 'Announce' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/presence/shift-end/answer',
        body: { locationId: CAT_ROOM.id, answer: 'time', until: '2026-10-27T01:15:00.000Z' },
      }),
    );
  });

  it('asks a person off their presence whether they are at the farm', async () => {
    const user = userEvent.setup();
    const fetch = asking({
      ...QUESTION,
      kind: 'off_shift',
      choices: [{ until: '2026-10-27T00:40:00.000Z', printers: [] }],
    });
    renderInApp(<QuickChange locationId={CAT_ROOM.id} zone="UTC" />, { clock, fetch });
    expect(await screen.findByText('Are you at the farm? Until when?')).toBeInTheDocument();
    expect(screen.queryByText('Until when are you staying today?')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Don’t ask today' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/presence/shift-end/answer',
        body: { locationId: CAT_ROOM.id, answer: 'stop_today' },
      }),
    );
  });

  it('shows nothing without a question', async () => {
    renderInApp(<QuickChange locationId={CAT_ROOM.id} zone="UTC" />, { clock, fetch: serve() });
    expect(await screen.findByRole('button', { name: 'Staying until…' })).toBeInTheDocument();
    expect(screen.queryByText('Until when are you staying today?')).not.toBeInTheDocument();
  });

  it('a stretch of my week may have a flexible end', async () => {
    const user = userEvent.setup();
    const fetch = serve(TABBY, (method, path, body) =>
      method === 'PUT' && path.startsWith('/api/schedules/me/') ? { status: 200, body } : null,
    );
    renderInApp(<MySchedulePanel />, { clock, fetch });
    await user.click(await screen.findByRole('radio', { name: 'Rows' }));
    await user.click(await screen.findByRole('button', { name: 'Add hours on Friday' }));
    await user.click(screen.getByRole('button', { name: 'Friday stretch 1: you may stay longer' }));
    fireEvent.change(screen.getByLabelText('Friday, stretch 1, maybe until'), {
      target: { value: '22:30' },
    });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: `/api/schedules/me/${CAT_ROOM.id}`,
        body: {
          weekly: [{ day: 5, from: '09:00', to: '17:00', latest: '22:30' }],
          breaks: [],
        },
      }),
    );
  });
});
