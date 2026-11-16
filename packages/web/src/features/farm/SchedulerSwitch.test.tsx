import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Me, PrinterView } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import {
  fakeFetch,
  me,
  printer,
  schedulerDecision,
  schedulerPlate,
  schedulerStart,
  TEST_NOW,
} from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import type { Decision, SchedulerModeState } from '../scheduler/queries.ts';
import { dueStarts, SchedulerSwitch } from './SchedulerSwitch.tsx';

const clock = new FakeClock(TEST_NOW);

const operator = me({ permissions: [...me().permissions, 'scheduler.mode'] });
const viewer = me({ roles: ['viewer'], permissions: ['printers.view', 'notifications.view'] });

const mittens = printer({ id: '00000000-0000-4000-8000-000000000031', name: 'Mittens' });
const luna = printer({ id: '00000000-0000-4000-8000-000000000032', name: 'Luna' });

/** Mittens's plate began to pre-heat ten minutes ago; Luna's waits for a person to confirm it. */
const due = schedulerDecision({
  printerId: mittens.id,
  mode: 'shadow',
  start: schedulerStart({
    plate: schedulerPlate({ plateName: 'Laser mouse ×3', heatAt: '2026-10-26T23:33:00.000Z' }),
  }),
});
const waiting = schedulerDecision({
  printerId: luna.id,
  mode: 'shadow',
  start: schedulerStart({
    awaitsConfirmation: true,
    plate: schedulerPlate({ plateName: 'Wand handle', heatAt: '2026-10-26T23:30:00.000Z' }),
  }),
});

function serve(
  user: Me,
  state: SchedulerModeState | null,
  options: { decisions?: Decision[]; refuse?: boolean } = {},
) {
  let current = state;
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/printers') return { status: 200, body: [mittens, luna] };
    if (path === '/api/scheduler/decisions') {
      return {
        status: 200,
        body: { mode: current?.mode ?? 'off', decisions: options.decisions ?? [] },
      };
    }
    if (path === '/api/scheduler/mode' && method === 'GET') {
      return current === null ? { status: 500 } : { status: 200, body: current };
    }
    if (path === '/api/scheduler/mode' && method === 'PUT') {
      if (options.refuse === true) {
        return {
          status: 409,
          body: { error: 'The scheduler is off', code: 'scheduler_off' },
        };
      }
      current = {
        mode: (body as { mode: 'on' | 'shadow' }).mode,
        changedAt: TEST_NOW.toISOString(),
        changedBy: user.username,
      };
      return { status: 200, body: current };
    }
    return { status: 404 };
  });
}

const shadowSince = (at: string): SchedulerModeState => ({
  mode: 'shadow',
  changedAt: at,
  changedBy: 'tiger',
});

describe('SchedulerSwitch', () => {
  beforeEach(() => activateLocale('en'));

  it('shows Auto and Shadow with who switched and when (scheduler switch spec 5.1, 5.3)', async () => {
    renderInApp(<SchedulerSwitch />, {
      clock,
      fetch: serve(operator, shadowSince('2026-10-26T19:30:00.000Z')),
    });
    const group = await screen.findByRole('radiogroup', { name: 'Scheduler' });
    expect(within(group).getByRole('radio', { name: 'Auto' })).not.toBeChecked();
    expect(within(group).getByRole('radio', { name: 'Shadow' })).toBeChecked();
    expect(screen.getByText('since 19:30, tiger')).toBeInTheDocument();
  });

  it('names the day of a change made on another day', async () => {
    renderInApp(<SchedulerSwitch />, {
      clock,
      fetch: serve(operator, shadowSince('2026-10-24T08:05:00.000Z')),
    });
    // The date reads in the person's date format, here the browser's English one.
    expect(await screen.findByText('since Oct 24, 08:05, tiger')).toBeInTheDocument();
  });

  it('switches to Shadow at once (spec 3.3)', async () => {
    const fetch = serve(operator, { ...shadowSince('2026-10-26T19:30:00.000Z'), mode: 'on' });
    renderInApp(<SchedulerSwitch />, { clock, fetch });
    await userEvent.click(await screen.findByRole('radio', { name: 'Shadow' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/scheduler/mode',
        body: { mode: 'shadow' },
      }),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await screen.findByText('since 23:43, whiskers')).toBeInTheDocument();
  });

  it('asks before Auto and lists the starts that are due (spec 5.6)', async () => {
    const fetch = serve(operator, shadowSince('2026-10-26T19:30:00.000Z'), {
      decisions: [due, waiting],
    });
    renderInApp(<SchedulerSwitch />, { clock, fetch });
    await userEvent.click(await screen.findByRole('radio', { name: 'Auto' }));
    const dialog = await screen.findByRole('dialog', { name: 'Switch the scheduler to Auto?' });
    expect(within(dialog).getByText('Starts at once:')).toBeInTheDocument();
    expect(within(dialog).getByText('Mittens: Laser mouse ×3')).toBeInTheDocument();
    // A start that waits for a person does not start by itself.
    expect(within(dialog).queryByText(/Luna/)).not.toBeInTheDocument();
    expect(fetch.calls.some((call) => call.method === 'PUT')).toBe(false);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Switch to Auto' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/scheduler/mode',
        body: { mode: 'on' },
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('says when nothing is due, and leaves the mode on Cancel', async () => {
    const fetch = serve(operator, shadowSince('2026-10-26T19:30:00.000Z'));
    renderInApp(<SchedulerSwitch />, { clock, fetch });
    await userEvent.click(await screen.findByRole('radio', { name: 'Auto' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Nothing is due to start right now.')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('radio', { name: 'Shadow' })).toBeChecked();
    expect(fetch.calls.some((call) => call.method === 'PUT')).toBe(false);
  });

  it('shows the reason of a refused switch and keeps the mode (spec 5.7)', async () => {
    renderInApp(<SchedulerSwitch />, {
      clock,
      fetch: serve(
        operator,
        { ...shadowSince('2026-10-26T19:30:00.000Z'), mode: 'on' },
        {
          refuse: true,
        },
      ),
    });
    await userEvent.click(await screen.findByRole('radio', { name: 'Shadow' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The scheduler is off');
    expect(screen.getByRole('radio', { name: 'Auto' })).toBeChecked();
  });

  it('shows the mode as a line to someone who may not switch (spec 5.4)', async () => {
    renderInApp(<SchedulerSwitch />, {
      clock,
      fetch: serve(viewer, shadowSince('2026-10-26T19:30:00.000Z')),
    });
    expect(await screen.findByText('Scheduler: Shadow')).toBeInTheDocument();
    expect(screen.getByText('since 19:30, tiger')).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
  });

  it('shows nothing while the scheduler is off or the mode cannot be read (spec 5.5, 5.7)', async () => {
    const off = serve(operator, { mode: 'off', changedAt: null, changedBy: null });
    const { unmount } = renderInApp(<SchedulerSwitch />, { clock, fetch: off });
    await waitFor(() =>
      expect(off.calls.some((call) => call.path === '/api/scheduler/mode')).toBe(true),
    );
    expect(screen.queryByText(/Scheduler/)).not.toBeInTheDocument();
    unmount();
    const broken = serve(operator, null);
    renderInApp(<SchedulerSwitch />, { clock, fetch: broken });
    await waitFor(() =>
      expect(broken.calls.some((call) => call.path === '/api/scheduler/mode')).toBe(true),
    );
    expect(screen.queryByText(/Scheduler/)).not.toBeInTheDocument();
  });

  it('reads Ukrainian', async () => {
    activateLocale('uk');
    renderInApp(<SchedulerSwitch />, {
      clock,
      fetch: serve(operator, shadowSince('2026-10-26T19:30:00.000Z')),
    });
    const group = await screen.findByRole('radiogroup', { name: 'Планувальник' });
    expect(within(group).getByRole('radio', { name: 'Тіньовий' })).toBeChecked();
    expect(screen.getByText('з 19:30, tiger')).toBeInTheDocument();
  });
});

describe('dueStarts', () => {
  const printers: PrinterView[] = [mittens, luna];

  it('lists the starts whose pre-heat has come, without those waiting for a person', () => {
    expect(dueStarts([due, waiting], printers, TEST_NOW)).toEqual([
      { printer: 'Mittens', plate: 'Laser mouse ×3' },
    ]);
  });

  it('leaves out a start still ahead, a likely one and a confirmed wait counts', () => {
    const later = schedulerDecision({
      printerId: mittens.id,
      start: schedulerStart({ plate: schedulerPlate({ heatAt: '2026-10-27T01:00:00.000Z' }) }),
    });
    const likely = { ...due, likely: true };
    const confirmed = schedulerDecision({
      printerId: luna.id,
      start: schedulerStart({
        awaitsConfirmation: true,
        confirmation: { confirmedAt: '2026-10-26T23:40:00.000Z', confirmedBy: 'tiger' },
        plate: schedulerPlate({ plateName: 'Wand handle', heatAt: '2026-10-26T23:30:00.000Z' }),
      }),
    });
    expect(dueStarts([later, likely, confirmed], printers, TEST_NOW)).toEqual([
      { printer: 'Luna', plate: 'Wand handle' },
    ]);
  });
});
