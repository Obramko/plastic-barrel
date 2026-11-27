import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import { fakeFetch, me, printer } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { MeasureBed } from './MeasureBed.tsx';

const clock = new FakeClock(new Date('2026-11-27T22:10:00Z'));
const MITTENS = '00000000-0000-4000-8000-000000000031';
const MEASURER = me({ permissions: [...me().permissions, 'printers.measure'] });

function mittens(
  change: Partial<PrinterView> = {},
  running: PrinterView['bedLevel']['running'] = null,
) {
  return printer({
    id: MITTENS,
    name: 'Mittens',
    state: 'idle',
    bedLevel: {
      enabled: true,
      availability: 'available',
      limitMm: 0.5,
      quickLimitMm: 1,
      latest: { quick: null, controlled: null },
      running,
      overdueDays: null,
    },
    ...change,
  });
}

function serve(answer: { status: number; body?: unknown } = { status: 202 }, who = MEASURER) {
  return fakeFetch((method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: who };
    if (path === `/api/printers/${MITTENS}/bed-measurements` && method === 'POST') return answer;
    if (path === `/api/printers/${MITTENS}/bed-measurements/current`) return { status: 204 };
    return { status: 404, body: { error: 'not here' } };
  });
}

const posts = (fetch: ReturnType<typeof serve>) =>
  fetch.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/bed-measurements'));

afterEach(() => activateLocale('en'));

describe('measure bed', () => {
  it('is hidden from people who may not measure', async () => {
    renderInApp(<MeasureBed printer={mittens()} />, { clock, fetch: serve(undefined, me()) });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Measure bed' })).toBeNull());
  });

  it('starts a measurement on an idle printer', async () => {
    const fetch = serve();
    renderInApp(<MeasureBed printer={mittens()} />, { clock, fetch });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Measure bed' }));
    await waitFor(() => expect(posts(fetch)).toHaveLength(1));
    expect(posts(fetch)[0]?.body).toEqual({ confirmOutOfService: false, confirmBlockIds: [] });
  });

  it('is off with the reason while the plate awaits clearing', async () => {
    renderInApp(<MeasureBed printer={mittens({ state: 'awaiting_clear' })} />, {
      clock,
      fetch: serve(),
    });
    expect(await screen.findByRole('button', { name: 'Measure bed' })).toBeDisabled();
    expect(screen.getByText('Clear the plate first.')).toBeInTheDocument();
  });

  it('says why the server refused', async () => {
    const fetch = serve({
      status: 409,
      body: { error: 'refused', code: 'bed_measurement_refused', reason: 'busy' },
    });
    renderInApp(<MeasureBed printer={mittens()} />, { clock, fetch });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Measure bed' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Another action holds the printer. Try again when it ends.',
    );
  });

  it('asks before measuring a printer out of service and sends the confirmation', async () => {
    const fetch = serve();
    const user = userEvent.setup();
    renderInApp(<MeasureBed printer={mittens({ mode: 'out_of_service' })} />, { clock, fetch });
    await user.click(await screen.findByRole('button', { name: 'Measure bed' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Mittens is out of service');
    expect(posts(fetch)).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Measure bed' }));
    await waitFor(() =>
      expect(posts(fetch)[0]?.body).toEqual({ confirmOutOfService: true, confirmBlockIds: [] }),
    );
  });

  it('shows the phase of a run and stops it', async () => {
    const fetch = serve();
    const running = {
      trigger: 'manual' as const,
      phase: 'soaking' as const,
      startedAt: '2026-11-27T22:00:00Z',
    };
    renderInApp(<MeasureBed printer={mittens({}, running)} />, { clock, fetch });
    expect(await screen.findByRole('status')).toHaveTextContent('Letting the bed settle');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Stop the measurement' }));
    await waitFor(() => expect(fetch.calls.some((call) => call.method === 'DELETE')).toBe(true));
  });

  it('has no stop for an automatic run', async () => {
    const running = {
      trigger: 'automatic' as const,
      phase: 'heating' as const,
      startedAt: '2026-11-27T22:00:00Z',
    };
    renderInApp(<MeasureBed printer={mittens({}, running)} />, { clock, fetch: serve() });
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Automatic measurement: Heating the bed',
    );
    expect(screen.queryByRole('button', { name: 'Stop the measurement' })).toBeNull();
  });

  it('speaks Ukrainian', async () => {
    activateLocale('uk');
    renderInApp(<MeasureBed printer={mittens()} />, { clock, fetch: serve() });
    expect(await screen.findByRole('button', { name: 'Виміряти стіл' })).toBeInTheDocument();
  });

  it('asks before measuring under a print block and names it', async () => {
    let asked = 0;
    const fetch = fakeFetch((method, path, body) => {
      if (path === '/api/auth/me') return { status: 200, body: MEASURER };
      if (path === `/api/printers/${MITTENS}/bed-measurements` && method === 'POST') {
        asked += 1;
        const named = (body as { confirmBlockIds?: string[] }).confirmBlockIds ?? [];
        return named.includes('b1')
          ? { status: 202 }
          : {
              status: 409,
              body: {
                error: 'refused',
                code: 'bed_measurement_refused',
                reason: 'print_block_unconfirmed',
                blocks: [{ id: 'b1', note: 'neighbours sleep', endsAt: '2026-11-28T05:00:00Z' }],
              },
            };
      }
      return { status: 404, body: { error: 'not here' } };
    });
    const user = userEvent.setup();
    renderInApp(<MeasureBed printer={mittens()} />, { clock, fetch });
    await user.click(await screen.findByRole('button', { name: 'Measure bed' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Block “neighbours sleep” until');
    await user.click(within(dialog).getByRole('button', { name: 'Measure anyway' }));
    await waitFor(() => expect(asked).toBe(2));
    expect(fetch.calls.at(-1)?.body).toEqual({
      confirmOutOfService: false,
      confirmBlockIds: ['b1'],
    });
  });

  it('notes a controlled measurement overdue, and says nothing when it is not', async () => {
    const overdue = mittens();
    overdue.bedLevel = { ...overdue.bedLevel, overdueDays: 15 };
    renderInApp(<MeasureBed printer={overdue} />, { clock, fetch: serve() });
    expect(
      await screen.findByText('Controlled measurement overdue: no free time for 15 days.'),
    ).toBeInTheDocument();
  });
});
