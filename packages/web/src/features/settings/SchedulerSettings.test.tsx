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

function renderTab(fetch = fakeFetch(() => ({ status: 404 }))) {
  renderInApp(<SchedulerSettings farm={farm} />, { clock, fetch });
  return fetch;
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
    expect(await printedRow()).toBe('Laser mice');
    expect(screen.getByText(/Fewer than two plates are queued|illustration/)).toBeInTheDocument();
  });

  it('cheapest saving highlights the post base', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(await screen.findByRole('radio', { name: /Cheapest saving/ }));
    expect(await printedRow()).toBe('Scratching post base');
  });

  it('priority only highlights the handles and hides the threshold', async () => {
    const user = userEvent.setup();
    renderTab();
    expect(await screen.findByRole('textbox', { name: /Threshold/ })).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: /Priority only/ }));
    expect(await printedRow()).toBe('Wand handles');
    expect(screen.queryByRole('textbox', { name: /Threshold/ })).toBeNull();
    expect(screen.queryByRole('textbox', { name: /Minimum saving/ })).toBeNull();
  });

  it('saves what changed in the section shown', async () => {
    const user = userEvent.setup();
    const fetch = renderTab(
      fakeFetch((method, path, body) =>
        method === 'PUT' && path === '/api/settings/farm'
          ? { status: 200, body: { farm: { ...farm, ...(body as object) } } }
          : { status: 404 },
      ),
    );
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
});
