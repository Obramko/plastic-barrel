import { DEFAULT_SETTINGS, FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { SettingsBody } from '../../app/api.ts';
import { fakeFetch, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { SchedulerSettings } from './SchedulerSettings.tsx';
import { pickExample } from './SwapTimeline.tsx';

const clock = new FakeClock(TEST_NOW);
const farm = { ...DEFAULT_SETTINGS } as unknown as SettingsBody['farm'];

/** The plates of scheduler spec 6.5: idle hours after each, in the order of priority. */
const PLATES = [
  { name: 'Wand handles', idleMin: 480 },
  { name: 'Laser mice', idleMin: 360 },
  { name: 'Scratching post base', idleMin: 300 },
];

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

/** Opens the section on choosing the plate, which follows the mode. */
async function openChoice(user = userEvent.setup()) {
  await user.click(await screen.findByRole('button', { name: 'Choosing the plate' }));
}

/** The row of the timeline that is printed. */
async function printedRow(): Promise<string> {
  const row = (await screen.findByText('gets printed')).closest('li');
  return within(row as HTMLElement).getAllByText(/./)[0]?.textContent ?? '';
}

describe('the swap example', () => {
  it('step by step stops where a step saves less than the threshold', () => {
    expect(pickExample(PLATES, 'step_by_step', 120)).toBe(1);
    expect(pickExample(PLATES, 'step_by_step', 30)).toBe(2);
  });

  it('cheapest saving takes the cheapest plate that saves the threshold against the top one', () => {
    expect(pickExample(PLATES, 'cheapest_saving', 120)).toBe(2);
    expect(pickExample(PLATES, 'cheapest_saving', 200)).toBe(0);
  });

  it('priority only keeps the top plate', () => {
    expect(pickExample(PLATES, 'priority_only', 0)).toBe(0);
  });
});

describe('the scheduler tab', () => {
  it('step by step highlights the mice', async () => {
    renderTab();
    await openChoice();
    expect(await printedRow()).toBe('Laser mice');
    expect(screen.getByText(/Fewer than two plates are queued|illustration/)).toBeInTheDocument();
  });

  it('cheapest saving highlights the post base', async () => {
    const user = userEvent.setup();
    renderTab();
    await openChoice(user);
    await user.click(await screen.findByRole('radio', { name: /Cheapest saving/ }));
    expect(await printedRow()).toBe('Scratching post base');
  });

  it('priority only highlights the handles and hides the threshold', async () => {
    const user = userEvent.setup();
    renderTab();
    await openChoice(user);
    expect(await screen.findByRole('textbox', { name: /Threshold/ })).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: /Priority only/ }));
    expect(await printedRow()).toBe('Wand handles');
    expect(screen.queryByRole('textbox', { name: /Threshold/ })).toBeNull();
    expect(screen.queryByRole('textbox', { name: /Minimum saving/ })).toBeNull();
  });

  it('saves what changed in the section shown', async () => {
    const user = userEvent.setup();
    const fetch = renderTab(saving());
    await openChoice(user);
    await user.click(await screen.findByRole('radio', { name: /Cheapest saving/ }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { swapStrategy: 'cheapest_saving' },
      }),
    );
  });

  it('keeps the presence and deadline settings in their own sections', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(await screen.findByRole('button', { name: 'Presence and spools' }));
    expect(screen.getByRole('textbox', { name: /A drop-in lasts/ })).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /Cheapest saving/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Deadlines' }));
    expect(screen.getByRole('textbox', { name: /Warn the owner ahead by/ })).toBeInTheDocument();
  });

  it('lists its sections in the order of a plate’s way through the farm', async () => {
    renderTab();
    const nav = await screen.findByRole('navigation', { name: 'Scheduler settings' });
    expect(
      within(nav)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual([
      'Mode',
      'Choosing the plate',
      'Visits',
      'Clearing',
      'Print start',
      'Presence and spools',
      'Deadlines',
    ]);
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
    // Both ends are one setting (ADR 0013), grouped under one name and one description.
    const range = screen.getByRole('group', { name: 'Time to change a spool' });
    expect(range).toHaveAccessibleDescription(/the scheduler plans a runout around it/);
    const quickest = within(range).getByRole('textbox', { name: /Quickest/ });
    const slowest = within(range).getByRole('textbox', { name: /Slowest/ });
    expect(quickest).toHaveAccessibleDescription(/The quickest a person changes a spool/);
    expect(slowest).toHaveAccessibleDescription(/The slowest a person changes a spool/);
    await user.clear(quickest);
    await user.type(quickest, '100');
    await user.clear(slowest);
    await user.type(slowest, '400');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { spoolChangeMinS: 100, spoolChangeMaxS: 400 },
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

  it('opens on the mode, off, shadow or auto, and saves the one chosen (scheduler switch spec 2.4)', async () => {
    const user = userEvent.setup();
    const fetch = renderTab(saving());
    const modes = await screen.findByRole('radiogroup', { name: 'Scheduler mode' });
    expect(
      within(modes)
        .getAllByRole('radio')
        .map((radio) => radio.closest('label')?.textContent),
    ).toEqual([
      expect.stringMatching(/^Off.*People start every print\.$/),
      expect.stringMatching(/^Shadow.*next to what people started\.$/),
      expect.stringMatching(/^Auto.*once a printer is cleared\.$/),
    ]);
    expect(within(modes).getByRole('radio', { name: /^Off/ })).toBeChecked();
    await user.click(within(modes).getByRole('radio', { name: /^Shadow/ }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { schedulerMode: 'shadow' },
      }),
    );
  });

  it('asks before saving Auto, and saves on the answer (scheduler switch spec 9.2)', async () => {
    const user = userEvent.setup();
    const fetch = renderTab(saving());
    const modes = await screen.findByRole('radiogroup', { name: 'Scheduler mode' });
    await user.click(within(modes).getByRole('radio', { name: /^Auto/ }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('dialog', { name: 'Switch the scheduler to Auto?' });
    expect(fetch.calls.some((call) => call.method === 'PUT')).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Switch to Auto' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { schedulerMode: 'on' },
      }),
    );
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
    ).toEqual(['Oct 26, 19:30 · tiger · Auto → Shadow', 'Oct 24, 08:05 · whiskers · Off → Auto']);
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
