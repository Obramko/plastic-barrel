import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { ClearingHold, Me, PrinterView } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import {
  fakeFetch,
  me,
  pressWhenEnabled,
  printer,
  TEST_NOW,
  visitPlan,
  visitResponse,
} from '../../test/fixtures.ts';

const clock = new FakeClock(TEST_NOW);

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

/** Set at 23:00 by whiskers, until 23:55 the same evening (the tests run in UTC). */
const visitors: ClearingHold = {
  id: '00000000-0000-4000-8000-0000000000d1',
  note: 'visitors on site',
  setBy: 'whiskers',
  startedAt: '2026-10-26T23:00:00.000Z',
  endsAt: '2026-10-26T23:55:00.000Z',
  announce: { recipients: 'nobody', groupChats: false },
};

const felix = printer({
  id: '00000000-0000-4000-8000-000000000013',
  name: 'Felix',
  state: 'awaiting_clear',
  waitingSince: '2026-10-26T23:13:00.000Z',
});
const socks = printer({
  id: '00000000-0000-4000-8000-000000000014',
  name: 'Socks',
  state: 'awaiting_clear',
  waitingSince: '2026-10-26T23:20:00.000Z',
});

/** What the dialog sends when the person leaves the choice of whom to tell as it is. */
const nobody = { recipients: 'nobody', groupChats: false };

const operator = me();
const holder = me({
  roles: ['admin'],
  permissions: ['printers.view', 'printers.operate', 'clearing.hold', 'notifications.view'],
});

function serve(
  user: Me,
  printers: PrinterView[],
  options: { hold?: ClearingHold | null; onHold?: boolean; groupChats?: number } = {},
) {
  let hold = options.hold ?? null;
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/printers' && method === 'GET') return { status: 200, body: printers };
    if (path === '/api/places') return { status: 200, body: [] };
    if (path === '/api/notifications') return { status: 200, body: [] };
    if (path === '/api/visit') {
      return {
        status: 200,
        body: visitResponse(
          visitPlan({
            onHold: options.onHold ?? false,
            next: {
              canGoAt: TEST_NOW.toISOString(),
              shouldGoAt: options.onHold === true ? null : TEST_NOW.toISOString(),
              printers: printers.map((p) => ({
                id: p.id,
                name: p.name,
                action: 'clear' as const,
                readyAt: p.waitingSince ?? TEST_NOW.toISOString(),
              })),
            },
          }),
        ),
      };
    }
    if (path === '/api/hold' && method === 'GET') return { status: 200, body: { hold } };
    if (path === '/api/channel-links/group-chats' && options.groupChats !== undefined) {
      return { status: 200, body: { count: options.groupChats } };
    }
    if (path === '/api/hold' && method === 'PUT') {
      const { note, endsAt, announce } = body as Pick<ClearingHold, 'note' | 'endsAt'> &
        Partial<Pick<ClearingHold, 'announce'>>;
      // Left out, a change keeps the hold's choice, as the server does.
      const told = announce ?? hold?.announce ?? visitors.announce;
      hold = { ...visitors, note, endsAt, setBy: user.username, announce: told };
      return { status: 200, body: { hold } };
    }
    if (path === '/api/printers/plate-cleared' && method === 'POST') {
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
    if (path === '/api/hold' && method === 'DELETE') {
      hold = null;
      return { status: 204 };
    }
    // The runs the plates wait on: none, so a clear names no run.
    if (path === '/api/print-runs') return { status: 200, body: [] };
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderApp(fetch: typeof globalThis.fetch, path = '/', at: FakeClock = clock) {
  return render(
    <App fetch={fetch} clock={at} history={createMemoryHistory({ initialEntries: [path] })} />,
  );
}

describe('clearing hold (spec 4.2.15)', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows a banner on every page while the hold lasts', async () => {
    const fetch = serve(operator, [felix], { hold: visitors });
    const farm = renderApp(fetch);
    const banner = async () => (await screen.findByText('— set by whiskers')).closest('p');
    expect(await banner()).toHaveTextContent(
      'Clearing on hold until 23:55: visitors on site — set by whiskers',
    );
    farm.unmount();
    renderApp(fetch, '/notifications');
    expect(await banner()).toHaveTextContent('Clearing on hold until 23:55: visitors on site');
  });

  it('shows no banner without a hold', async () => {
    renderApp(serve(operator, [felix]));
    await screen.findByRole('button', { name: 'Mark Felix as cleared' });
    expect(screen.queryByText(/set by/)).not.toBeInTheDocument();
  });

  it('keeps Cleared enabled during the hold and says why, counting the waiting printers', async () => {
    renderApp(serve(operator, [felix, socks], { hold: visitors, onHold: true }));
    const why = await screen.findByText(/Leave the prints on the beds: 2 printers wait/);
    const cleared = screen.getByRole('button', { name: 'Mark Felix as cleared' });
    // Enabled once the runs the plates wait on are read, which a clear needs to name them.
    await waitFor(() => expect(cleared).toBeEnabled());
    expect(cleared).toHaveAccessibleDescription(
      'Clearing on hold until 23:55: visitors on site. Leave the prints on the beds: 2 printers wait until the hold ends.',
    );
    expect(why).toBeInTheDocument();
    expect(await screen.findByText('Nobody is called while clearing is on hold')).toBeVisible();
  });

  it('asks before recording a plate cleared during the hold, and records it on confirm', async () => {
    const user = userEvent.setup();
    const fetch = serve(operator, [felix, socks], { hold: visitors });
    renderApp(fetch);
    await screen.findByText(/Leave the prints on the beds/);
    const cleared = screen.getByRole('button', { name: 'Mark Felix as cleared' });
    await waitFor(() => expect(cleared).toBeEnabled());
    await user.click(cleared);
    const dialog = await screen.findByRole('dialog', {
      name: 'Mark the plate as already cleared?',
    });
    expect(dialog).toHaveTextContent('Clearing is on hold until 23:55: visitors on site.');
    expect(fetch.calls.some((call) => call.path === '/api/printers/plate-cleared')).toBe(false);

    await user.click(within(dialog).getByRole('button', { name: 'Mark as cleared' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(
      fetch.calls.filter((call) => call.path === '/api/printers/plate-cleared').map((c) => c.body),
    ).toEqual([{ printers: [{ id: felix.id }] }]);
  });

  it('adds no second full stop after a note that ends with one', async () => {
    const user = userEvent.setup();
    const hold = { ...visitors, note: 'visitors on site.' };
    renderApp(serve(operator, [felix], { hold }));
    const why = await screen.findByText(/Leave the print on the bed/);
    expect(why).toHaveTextContent(
      'Clearing on hold until 23:55: visitors on site. Leave the print on the bed:',
    );
    await pressWhenEnabled(user, screen.getByRole('button', { name: 'Mark Felix as cleared' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Mark the plate as already cleared?',
    });
    expect(dialog).toHaveTextContent('Clearing is on hold until 23:55: visitors on site.Cancel');
  });

  it('adds no second full stop on the printer page either', async () => {
    renderApp(
      serve(operator, [felix], { hold: { ...visitors, note: 'visitors on site?' } }),
      `/printers/${felix.id}`,
    );
    const plate = await screen.findByRole('region', { name: 'Plate to clear' });
    await waitFor(() =>
      expect(plate).toHaveTextContent(
        'Clearing on hold until 23:55: visitors on site? Leave the print on the bed until the hold ends.',
      ),
    );
  });

  it('records nothing when the person cancels', async () => {
    const user = userEvent.setup();
    const fetch = serve(operator, [felix], { hold: visitors });
    renderApp(fetch);
    await screen.findByText(/Leave the print on the bed/);
    await pressWhenEnabled(user, screen.getByRole('button', { name: 'Mark Felix as cleared' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Mark the plate as already cleared?',
    });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(fetch.calls.some((call) => call.path === '/api/printers/plate-cleared')).toBe(false);
    expect(screen.getByRole('button', { name: 'Mark Felix as cleared' })).toBeEnabled();
  });

  it('records a plate cleared without asking when there is no hold', async () => {
    const user = userEvent.setup();
    const fetch = serve(operator, [felix]);
    renderApp(fetch);
    await pressWhenEnabled(
      user,
      await screen.findByRole('button', { name: 'Mark Felix as cleared' }),
    );
    await waitFor(() =>
      expect(fetch.calls.some((call) => call.path === '/api/printers/plate-cleared')).toBe(true),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('counts the waiting printers and asks in Ukrainian', async () => {
    const user = userEvent.setup();
    activateLocale('uk');
    renderApp(serve(operator, [felix, socks], { hold: visitors }));
    expect(
      await screen.findByText(/Залиште друки на столах: 2 принтери чекають/),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Позначити, що з Felix знято друк' }));
    const dialog = await screen.findByRole('dialog', { name: 'Позначити, що друк уже знято?' });
    expect(dialog).toHaveTextContent('Діє заборона зняття до 23:55: visitors on site.');
  });

  it('asks before recording on the printer page during the hold', async () => {
    const user = userEvent.setup();
    const fetch = serve(operator, [felix], { hold: visitors });
    renderApp(fetch, `/printers/${felix.id}`);
    const plate = await screen.findByRole('region', { name: 'Plate to clear' });
    await waitFor(() =>
      expect(plate).toHaveTextContent('Leave the print on the bed until the hold ends.'),
    );
    const cleared = within(plate).getByRole('button', { name: 'Cleared' });
    expect(cleared).toBeEnabled();
    await user.click(cleared);
    const dialog = await screen.findByRole('dialog', {
      name: 'Mark the plate as already cleared?',
    });
    expect(fetch.calls.some((call) => call.path === '/api/printers/plate-cleared')).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Mark as cleared' }));
    await waitFor(() =>
      expect(
        fetch.calls
          .filter((call) => call.path === '/api/printers/plate-cleared')
          .map((c) => c.body),
      ).toEqual([{ printers: [{ id: felix.id }] }]),
    );
  });

  it('offers no hold controls without clearing.hold', async () => {
    renderApp(serve(operator, [felix]));
    await screen.findByRole('button', { name: 'Mark Felix as cleared' });
    expect(screen.queryByRole('button', { name: 'Farm menu' })).not.toBeInTheDocument();
  });

  it('sets a hold until a time today, from the farm menu', async () => {
    const user = userEvent.setup();
    const fetch = serve(holder, [felix]);
    renderApp(fetch);
    await user.click(await screen.findByRole('button', { name: 'Farm menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Hold clearing…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Hold clearing' });
    await user.type(within(dialog).getByRole('textbox', { name: /Why/ }), 'visitors on site');
    await user.click(within(dialog).getByRole('radio', { name: 'At a time' }));
    expect(within(dialog).getByLabelText(/End date/)).toHaveValue('2026-10-26');
    fireEvent.change(within(dialog).getByLabelText(/End time/), { target: { value: '23:55' } });
    await user.click(within(dialog).getByRole('button', { name: 'Hold clearing' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(fetch.calls.find((call) => call.method === 'PUT')?.body).toEqual({
      note: 'visitors on site',
      endsAt: '2026-10-26T23:55:00.000Z',
      announce: nobody,
    });
    expect(await screen.findByText(/— set by whiskers/)).toBeInTheDocument();
  });

  it('choosing group chats only on a farm without one shows the warning', async () => {
    const user = userEvent.setup();
    const fetch = serve(holder, [felix], { groupChats: 0 });
    renderApp(fetch);
    await user.click(await screen.findByRole('button', { name: 'Farm menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Hold clearing…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Hold clearing' });
    const warning = 'The farm has no group chat, so nobody will be told.';
    expect(within(dialog).queryByText(warning)).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('checkbox', { name: 'Tell the group chats too' }));
    expect(await within(dialog).findByText(warning)).toBeInTheDocument();
  });

  it('takes a time already past today as tomorrow, and an open hold without one', async () => {
    const user = userEvent.setup();
    const fetch = serve(holder, [felix]);
    renderApp(fetch);
    await user.click(await screen.findByRole('button', { name: 'Farm menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Hold clearing…' }));
    let dialog = await screen.findByRole('dialog', { name: 'Hold clearing' });
    await user.type(within(dialog).getByRole('textbox', { name: /Why/ }), 'film crew');
    await user.click(within(dialog).getByRole('radio', { name: 'At a time' }));
    fireEvent.change(within(dialog).getByLabelText(/End time/), { target: { value: '08:00' } });
    expect(within(dialog).getByLabelText(/End date/)).toHaveValue('2026-10-27');
    await user.click(within(dialog).getByRole('button', { name: 'Hold clearing' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(fetch.calls.filter((call) => call.method === 'PUT').at(-1)?.body).toEqual({
      note: 'film crew',
      endsAt: '2026-10-27T08:00:00.000Z',
      announce: nobody,
    });

    await user.click(screen.getByRole('button', { name: 'Farm menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Change the hold…' }));
    dialog = await screen.findByRole('dialog', { name: 'Change the hold' });
    expect(within(dialog).getByRole('textbox', { name: /Why/ })).toHaveValue('film crew');
    await user.click(within(dialog).getByRole('radio', { name: 'When someone ends it' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(fetch.calls.filter((call) => call.method === 'PUT').at(-1)?.body).toEqual({
      note: 'film crew',
      endsAt: null,
    });
  });

  it('reads the clock when the hold is saved, not when the dialog opened', async () => {
    const user = userEvent.setup();
    const fetch = serve(holder, [felix]);
    const later = new FakeClock(TEST_NOW);
    renderApp(fetch, '/', later);
    await user.click(await screen.findByRole('button', { name: 'Farm menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Hold clearing…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Hold clearing' });
    await user.type(within(dialog).getByRole('textbox', { name: /Why/ }), 'visitors on site');
    await user.click(within(dialog).getByRole('radio', { name: 'At a time' }));
    fireEvent.change(within(dialog).getByLabelText(/End time/), { target: { value: '23:44' } });
    // 23:44 was still ahead when the dialog opened at 23:43; by the time it is saved it has passed.
    later.advance(70_000);
    await user.click(within(dialog).getByRole('button', { name: 'Hold clearing' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(fetch.calls.find((call) => call.method === 'PUT')?.body).toEqual({
      note: 'visitors on site',
      endsAt: '2026-10-27T23:44:00.000Z',
      announce: nobody,
    });
  });

  it('keeps the date of a hold that ends days ahead when it is changed', async () => {
    const user = userEvent.setup();
    const fetch = serve(holder, [felix], {
      hold: { ...visitors, endsAt: '2026-10-29T09:00:00.000Z' },
    });
    renderApp(fetch);
    await screen.findByText(/— set by whiskers/);
    await user.click(await screen.findByRole('button', { name: 'Farm menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Change the hold…' }));
    let dialog = await screen.findByRole('dialog', { name: 'Change the hold' });
    expect(within(dialog).getByLabelText(/End date/)).toHaveValue('2026-10-29');
    const why = within(dialog).getByRole('textbox', { name: /Why/ });
    await user.clear(why);
    await user.type(why, 'film crew');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(fetch.calls.filter((call) => call.method === 'PUT').at(-1)?.body).toEqual({
      note: 'film crew',
      endsAt: '2026-10-29T09:00:00.000Z',
    });

    await user.click(screen.getByRole('button', { name: 'Farm menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Change the hold…' }));
    dialog = await screen.findByRole('dialog', { name: 'Change the hold' });
    fireEvent.change(within(dialog).getByLabelText(/End time/), { target: { value: '10:30' } });
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(fetch.calls.filter((call) => call.method === 'PUT').at(-1)?.body).toEqual({
      note: 'film crew',
      endsAt: '2026-10-29T10:30:00.000Z',
    });
  });

  it('shows whom a changed hold tells, and keeps it unless the person changes it', async () => {
    const user = userEvent.setup();
    const admins = { recipients: 'admins', groupChats: true } as const;
    const fetch = serve(holder, [felix], { hold: { ...visitors, announce: admins } });
    renderApp(fetch);
    await screen.findByText(/— set by whiskers/);
    await user.click(await screen.findByRole('button', { name: 'Farm menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Change the hold…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change the hold' });
    expect(within(dialog).getByRole('button', { name: /Tell/ })).toHaveTextContent('Admins');
    expect(
      within(dialog).getByRole('checkbox', { name: 'Tell the group chats too' }),
    ).toBeChecked();
    const why = within(dialog).getByRole('textbox', { name: /Why/ });
    await user.clear(why);
    await user.type(why, 'film crew');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(fetch.calls.filter((call) => call.method === 'PUT').at(-1)?.body).toEqual({
      note: 'film crew',
      endsAt: '2026-10-26T23:55:00.000Z',
    });
  });

  it('sets a hold that ends on a picked day, telling the people it is asked to', async () => {
    const user = userEvent.setup();
    const fetch = serve(holder, [felix]);
    renderApp(fetch);
    await user.click(await screen.findByRole('button', { name: 'Farm menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Hold clearing…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Hold clearing' });
    await user.type(within(dialog).getByRole('textbox', { name: /Why/ }), 'vet visit');
    // Nobody is told unless the person picks whom.
    expect(within(dialog).getByRole('button', { name: /Tell/ })).toHaveTextContent('Nobody');
    const chats = within(dialog).getByRole('checkbox', { name: 'Tell the group chats too' });
    expect(chats).not.toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: /Tell/ }));
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Nobody',
      'People on shift',
      'Everyone who works at the farm',
      'Admins',
    ]);
    await user.click(screen.getByRole('option', { name: 'People on shift' }));
    await user.click(chats);
    await user.click(within(dialog).getByRole('radio', { name: 'At a time' }));
    fireEvent.change(within(dialog).getByLabelText(/End date/), {
      target: { value: '2026-11-02' },
    });
    fireEvent.change(within(dialog).getByLabelText(/End time/), { target: { value: '09:00' } });
    await user.click(within(dialog).getByRole('button', { name: 'Hold clearing' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(fetch.calls.find((call) => call.method === 'PUT')?.body).toEqual({
      note: 'vet visit',
      endsAt: '2026-11-02T09:00:00.000Z',
      announce: { recipients: 'on_shift', groupChats: true },
    });
  });

  it('refuses an end that has already passed', async () => {
    const user = userEvent.setup();
    const fetch = serve(holder, [felix]);
    renderApp(fetch);
    await user.click(await screen.findByRole('button', { name: 'Farm menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Hold clearing…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Hold clearing' });
    await user.type(within(dialog).getByRole('textbox', { name: /Why/ }), 'vet visit');
    await user.click(within(dialog).getByRole('radio', { name: 'At a time' }));
    fireEvent.change(within(dialog).getByLabelText(/End time/), { target: { value: '08:00' } });
    // Picking today for a time already gone this morning.
    fireEvent.change(within(dialog).getByLabelText(/End date/), {
      target: { value: '2026-10-26' },
    });
    await user.click(within(dialog).getByRole('button', { name: 'Hold clearing' }));
    expect(await within(dialog).findByText('The end must be in the future.')).toBeInTheDocument();
    expect(fetch.calls.some((call) => call.method === 'PUT')).toBe(false);

    fireEvent.change(within(dialog).getByLabelText(/End date/), {
      target: { value: '2026-10-27' },
    });
    await user.click(within(dialog).getByRole('button', { name: 'Hold clearing' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(fetch.calls.find((call) => call.method === 'PUT')?.body).toEqual({
      note: 'vet visit',
      endsAt: '2026-10-27T08:00:00.000Z',
      announce: nobody,
    });
  });

  it('ends the hold after asking', async () => {
    const user = userEvent.setup();
    const fetch = serve(holder, [felix], { hold: visitors });
    renderApp(fetch);
    await screen.findByText(/— set by whiskers/);
    await user.click(await screen.findByRole('button', { name: 'Farm menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'End hold' }));
    const dialog = await screen.findByRole('dialog', { name: 'End the clearing hold?' });
    await user.click(within(dialog).getByRole('button', { name: 'End hold' }));
    await waitFor(() => expect(screen.queryByText(/— set by whiskers/)).not.toBeInTheDocument());
    expect(fetch.calls.some((call) => call.method === 'DELETE' && call.path === '/api/hold')).toBe(
      true,
    );
  });
});
