import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import { fakeFetch, me } from '../../test/fixtures.ts';

// Monday 16 November 2026, 23:30; the person reads time in UTC.
const clock = new FakeClock(new Date('2026-11-16T23:30:00Z'));

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const ann = me({ permissions: ['notifications.view', 'printers.view'] });
const FARM_SETTINGS = { language: 'en', timeZone: 'UTC', notificationGroupS: 30 } as const;

interface Quiet {
  weekly: Array<{ day: number; from: string; to: string }>;
  until: string | null;
  dangerRings: boolean;
  modes: { now: string; visit: string; dispatcher: string };
  reports: { evening: string[]; morning: string[] };
  timeZone: string;
  quietUntil: string | null;
  next: { from: string; to: string } | null;
}

const MONDAY_NIGHT: Quiet = {
  weekly: [{ day: 1, from: '23:00', to: '07:00' }],
  until: null,
  dangerRings: true,
  modes: { now: 'silent', visit: 'silent', dispatcher: 'silent' },
  reports: { evening: [], morning: [] },
  timeZone: 'UTC',
  quietUntil: '2026-11-17T07:00:00.000Z',
  next: { from: '2026-11-23T23:00:00.000Z', to: '2026-11-24T07:00:00.000Z' },
};
const NONE: Quiet = {
  weekly: [],
  until: null,
  dangerRings: true,
  modes: { now: 'silent', visit: 'silent', dispatcher: 'silent' },
  reports: { evening: [], morning: [] },
  timeZone: 'UTC',
  quietUntil: null,
  next: null,
};

function serve(start: Quiet, language?: 'uk') {
  let quiet = start;
  const mine = language === undefined ? {} : { language };
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: ann };
    if (path === '/api/settings') {
      return {
        status: 200,
        body: { farm: FARM_SETTINGS, mine, effective: { ...FARM_SETTINGS, ...mine } },
      };
    }
    if (path === '/api/channel-links/mine') return { status: 200, body: [] };
    if (path === '/api/channel-links/telegram/bot') {
      return { status: 200, body: { username: null, reportedAt: null } };
    }
    if (path === '/api/me/quiet-hours' && method === 'GET') return { status: 200, body: quiet };
    if (path === '/api/me/quiet-hours' && method === 'PUT') {
      quiet = { ...quiet, ...(body as object) };
      return { status: 200, body: quiet };
    }
    if (path === '/api/me/quiet-hours/until' && method === 'PUT') {
      const choice = body as { until?: string | null; morning?: true };
      const until = choice.morning === true ? '2026-11-17T08:00:00.000Z' : (choice.until ?? null);
      quiet = { ...quiet, until, quietUntil: until };
      return { status: 200, body: quiet };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

async function openQuietHours(fetch: typeof globalThis.fetch) {
  const history = createMemoryHistory({
    initialEntries: ['/notification-settings?section=what-and-when'],
  });
  render(<App fetch={fetch} clock={clock} history={history} />);
  return screen.findByRole('region', { name: 'Quiet hours' });
}

describe('quiet hours on the Notifications tab (spec 4.8.3a)', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('says whether I am quiet now and shows my week', async () => {
    const region = await openQuietHours(serve(MONDAY_NIGHT));
    expect(await within(region).findByText('Quiet now, until 07:00.')).toBeInTheDocument();
    expect(within(region).getByRole('checkbox', { name: 'Monday' })).toBeChecked();
    expect(within(region).getByRole('checkbox', { name: 'Tuesday' })).not.toBeChecked();
    expect(within(region).getByRole('textbox', { name: 'Monday from' })).toHaveValue('23:00');
    expect(within(region).getByRole('textbox', { name: 'Monday to' })).toHaveValue('07:00');
    expect(within(region).getByText('until the next day')).toBeInTheDocument();
    expect(within(region).getByRole('switch', { name: /Danger to the hardware/ })).toBeChecked();
  });

  it('copies Monday to every day and saves the week with the switch', async () => {
    const fetch = serve(MONDAY_NIGHT);
    const region = await openQuietHours(fetch);
    const user = userEvent.setup();
    await user.click(
      await within(region).findByRole('button', { name: 'Same as Monday on every day' }),
    );
    expect(within(region).getByRole('checkbox', { name: 'Sunday' })).toBeChecked();
    await user.click(within(region).getByRole('checkbox', { name: 'Saturday' }));
    await user.click(within(region).getByRole('switch', { name: /Danger to the hardware/ }));
    await user.click(within(region).getByRole('button', { name: 'Save quiet hours' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/me/quiet-hours',
        body: {
          weekly: [1, 2, 3, 4, 5, 7].map((day) => ({ day, from: '23:00', to: '07:00' })),
          dangerRings: false,
          modes: { now: 'silent', visit: 'silent', dispatcher: 'silent' },
          reports: { evening: [], morning: [] },
        },
      }),
    );
    expect(await within(region).findByText('Saved.')).toBeInTheDocument();
  });

  it('puts a shelf into the morning report and lets the Now shelf ring as by day', async () => {
    const fetch = serve(MONDAY_NIGHT);
    const region = await openQuietHours(fetch);
    const user = userEvent.setup();
    const visit = await within(region).findByRole('radiogroup', {
      name: 'Visit inside quiet hours',
    });
    await user.click(within(visit).getByRole('radio', { name: 'Into the report' }));
    const now = within(region).getByRole('radiogroup', { name: 'Now inside quiet hours' });
    await user.click(within(now).getByRole('radio', { name: 'As by day' }));
    // As by day, everything on the Now shelf rings: the danger switch has nothing left to do.
    expect(within(region).queryByRole('switch', { name: /Danger to the hardware/ })).toBeNull();
    await user.click(within(region).getByRole('button', { name: 'Save quiet hours' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/me/quiet-hours',
        body: {
          weekly: MONDAY_NIGHT.weekly,
          dangerRings: true,
          modes: { now: 'as_day', visit: 'report', dispatcher: 'silent' },
          reports: { evening: [], morning: [] },
        },
      }),
    );
  });

  it('sets "do not disturb" for an hour and turns the sound back on', async () => {
    const fetch = serve(NONE);
    const region = await openQuietHours(fetch);
    const user = userEvent.setup();
    expect(await within(region).findByText('Not quiet now.')).toBeInTheDocument();
    await user.click(within(region).getByRole('button', { name: '1 hour' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/me/quiet-hours/until',
        body: { until: '2026-11-17T00:30:00.000Z' },
      }),
    );
    expect(await within(region).findByText('Do not disturb until 00:30.')).toBeInTheDocument();
    await user.click(within(region).getByRole('button', { name: 'Turn the sound back on' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/me/quiet-hours/until',
        body: { until: null },
      }),
    );
    expect(await within(region).findByText('Not quiet now.')).toBeInTheDocument();
  });

  it('sets "do not disturb" until morning and until a time I type', async () => {
    const fetch = serve(NONE);
    const region = await openQuietHours(fetch);
    const user = userEvent.setup();
    await user.click(await within(region).findByRole('button', { name: 'Until morning' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/me/quiet-hours/until',
        body: { morning: true },
      }),
    );
    // 18:00 has passed today, so it means tomorrow.
    await user.type(within(region).getByRole('textbox', { name: 'Until a time' }), '18:00');
    await user.click(within(region).getByRole('button', { name: 'Set' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/me/quiet-hours/until',
        body: { until: '2026-11-17T18:00:00.000Z' },
      }),
    );
  });

  it('speaks Ukrainian', async () => {
    const history = createMemoryHistory({
      initialEntries: ['/notification-settings?section=what-and-when'],
    });
    render(<App fetch={serve(MONDAY_NIGHT, 'uk')} clock={clock} history={history} />);
    const region = await screen.findByRole('region', { name: 'Тихі години' });
    expect(await within(region).findByText('Зараз тихо, до 07:00.')).toBeInTheDocument();
    expect(within(region).getByRole('button', { name: 'До ранку' })).toBeInTheDocument();
  });
});
