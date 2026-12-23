import { DEFAULT_SETTINGS, FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { SettingsBody } from '../../app/api.ts';
import { fakeFetch, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { SchedulerSettings } from './SchedulerSettings.tsx';

const clock = new FakeClock(TEST_NOW);
const farm = { ...DEFAULT_SETTINGS } as unknown as SettingsBody['farm'];

const saving = () =>
  fakeFetch((method, path, body) =>
    method === 'PUT' && path === '/api/settings/farm'
      ? { status: 200, body: { farm: { ...farm, ...(body as object) } } }
      : { status: 404 },
  );

/** Puts a new value in a number field. */
async function fill(user: ReturnType<typeof userEvent.setup>, name: RegExp, value: string) {
  const field = screen.getByRole('textbox', { name });
  await user.clear(field);
  await user.type(field, value);
}

function renderTab(fetch = fakeFetch(() => ({ status: 404 }))) {
  renderInApp(<SchedulerSettings farm={farm} />, { clock, fetch });
  return fetch;
}

describe('the scheduler tab', () => {
  it('keeps the presence settings in their own section', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(await screen.findByRole('button', { name: 'Presence and spools' }));
    expect(screen.getByRole('textbox', { name: /A drop-in lasts/ })).toBeInTheDocument();
  });

  it('lists its sections in the order of a plate’s way through the farm', async () => {
    renderTab();
    const nav = await screen.findByRole('navigation', { name: 'Scheduler settings' });
    expect(
      within(nav)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Mode', 'Visits', 'Clearing', 'Print start', 'Presence and spools']);
  });

  it('sets what the queues of the farm take from a group first, of two values', async () => {
    const user = userEvent.setup();
    const fetch = renderTab(saving());
    const field = await screen.findByRole('radiogroup', {
      name: 'What to take from a group first',
    });
    expect(within(field).getAllByRole('radio')).toHaveLength(2);
    expect(within(field).getByRole('radio', { name: /The missing part first/ })).toBeChecked();
    await user.click(within(field).getByRole('radio', { name: /Less idle time/ }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { groupPick: 'least_idle' },
      }),
    );
  });

  it('sets when people are called for a visit', async () => {
    const user = userEvent.setup();
    const fetch = renderTab(saving());
    await user.click(await screen.findByRole('button', { name: 'Visits' }));
    expect(screen.getByRole('textbox', { name: /Visit tolerance/ })).toHaveAccessibleDescription(
      /How long a visit may wait for more printers/,
    );
    expect(
      screen.getByRole('textbox', { name: /Minimum time between visits/ }),
    ).toHaveAccessibleDescription(/Never call people more often than this/);
    expect(
      screen.getByRole('textbox', { name: /Printers allowed to stand idle/ }),
    ).toHaveAccessibleDescription(/How many printers may stand idle before anyone is called/);
    await fill(user, /Visit tolerance/, '35');
    await fill(user, /Minimum time between visits/, '60');
    await fill(user, /Printers allowed to stand idle/, '2');
    await fill(user, /Time to arrive after/, '45');
    expect(
      screen.getByRole('textbox', { name: /Wait for the rest of the visit/ }),
    ).toHaveAccessibleDescription(/identical printers take the same plate/);
    await fill(user, /Wait for the rest of the visit/, '5');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: {
          visitToleranceMin: 35,
          visitIntervalMin: 60,
          visitIdleAllowance: 2,
          onMyWayTimeoutMin: 45,
          chooseTogetherMin: 5,
        },
      }),
    );
  }, 15_000);

  it('sets how long clearing takes and how long a print cools first', async () => {
    const user = userEvent.setup();
    const fetch = renderTab(saving());
    await user.click(await screen.findByRole('button', { name: 'Clearing' }));
    // Both ends are one setting (ADR 0013), grouped under one name and one description.
    const range = screen.getByRole('group', { name: 'Clearing time per printer (seconds)' });
    expect(range).toHaveAccessibleDescription(
      'How long a person takes to clear one printer. Some people are faster, so it is a range.',
    );
    expect(range).toHaveTextContent(
      'with 9 printers waiting and 60 seconds each, 9 minutes before the last print ends',
    );
    expect(range).toHaveTextContent('so it never promises a start too early');
    const shortest = within(range).getByRole('textbox', { name: 'Shortest' });
    const longest = within(range).getByRole('textbox', { name: 'Longest' });
    await user.clear(shortest);
    await user.type(shortest, '20');
    await user.clear(longest);
    await user.type(longest, '120');
    await fill(user, /Cooling before clearing/, '15');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { clearMinS: 20, clearMaxS: 120, coolingMin: 15 },
      }),
    );
  }, 15_000);

  it('sets what a print start adds to a plate', async () => {
    const user = userEvent.setup();
    const fetch = renderTab(saving());
    await user.click(await screen.findByRole('button', { name: 'Print start' }));
    expect(screen.getByRole('textbox', { name: /Bed pre-heat time/ })).toHaveAccessibleDescription(
      /How many minutes the bed takes to heat up/,
    );
    expect(screen.getByRole('textbox', { name: /Start mesh time/ })).toHaveAccessibleDescription(
      /How many minutes the printer’s own bed mesh takes/,
    );
    await fill(user, /Bed pre-heat time/, '12');
    await fill(user, /Start mesh time/, '4');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { preheatMin: 12, startMeshMin: 4 },
      }),
    );
  }, 15_000);

  it('sets how long a person takes to change a spool', async () => {
    const user = userEvent.setup();
    const fetch = renderTab(saving());
    await user.click(await screen.findByRole('button', { name: 'Presence and spools' }));
    // One time, the slowest: a visit plans a spool change for this long.
    expect(screen.queryByRole('textbox', { name: /Quickest/ })).toBeNull();
    const time = screen.getByRole('textbox', { name: /Time to change a spool/ });
    expect(time).toHaveAccessibleDescription(/A visit plans a spool change for this long/);
    await user.clear(time);
    await user.type(time, '400');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { spoolChangeMaxS: 400 },
      }),
    );
  }, 15_000);

  it('saves changes from several sections with one press', async () => {
    const user = userEvent.setup();
    const fetch = renderTab(saving());
    await user.click(await screen.findByRole('button', { name: 'Visits' }));
    await fill(user, /Visit tolerance/, '35');
    await user.click(screen.getByRole('button', { name: 'Clearing' }));
    await fill(user, /Cooling before clearing/, '15');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { visitToleranceMin: 35, coolingMin: 15 },
      }),
    );
  }, 15_000);

  it('opens on the mode, which turns auto starts off and on (rethink spec 11.6c)', async () => {
    renderTab(saving());
    const modes = await screen.findByRole('radiogroup', { name: 'Scheduler mode' });
    expect(
      within(modes)
        .getAllByRole('radio')
        .map((radio) => radio.closest('label')?.textContent),
    ).toEqual([
      expect.stringMatching(/^Off.*People start every print\.$/),
      expect.stringMatching(/^On.*each by the scheduler of its queue\.$/),
    ]);
    expect(within(modes).getByRole('radio', { name: /^Off/ })).toBeChecked();
  });

  it('lists the last changes of the mode under the choice (scheduler switch spec 7.2)', async () => {
    renderTab(
      fakeFetch((_method, path) =>
        path === '/api/scheduler/mode-changes'
          ? {
              status: 200,
              body: {
                changes: [
                  { from: 'on', to: 'shadow', at: '2026-10-26T19:30:00.000Z', by: 'tiger' },
                  { from: 'off', to: 'on', at: '2026-10-24T08:05:00.000Z', by: 'whiskers' },
                ],
              },
            }
          : { status: 404 },
      ),
    );
    const list = await screen.findByRole('list', { name: 'Recent changes of the mode' });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Oct 26, 19:30 · tiger · On → Shadow', 'Oct 24, 08:05 · whiskers · Off → On']);
  });

  it('says when no change of the mode is recorded', async () => {
    renderTab(
      fakeFetch((_method, path) =>
        path === '/api/scheduler/mode-changes'
          ? { status: 200, body: { changes: [] } }
          : { status: 404 },
      ),
    );
    expect(await screen.findByText('No change of the mode recorded yet.')).toBeInTheDocument();
  });

  it('says that values go from the whole farm down to a printer or a person', async () => {
    renderTab();
    expect(await screen.findByText(/down to a printer or a person/)).toBeInTheDocument();
  });
});
