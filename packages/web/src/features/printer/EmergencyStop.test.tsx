import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { Me, PrinterView } from '../../app/api.ts';
import { fakeFetch, me, printer, printing, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { EmergencyStop, KlipperShutDown } from './EmergencyStop.tsx';

const clock = new FakeClock(TEST_NOW);
const STOP = `/api/printers/${printer().id}/emergency-stop`;

function show(
  view: PrinterView,
  answer: { status: number; body?: unknown } = { status: 204 },
  user: Me = me(),
  onAsking?: (asking: boolean) => void,
) {
  const fetch = fakeFetch((method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (method === 'POST' && path === STOP) return answer;
    return { status: 404 };
  });
  renderInApp(<EmergencyStop printer={view} onAsking={onAsking} />, { clock, fetch });
  return fetch;
}

const stops = (fetch: ReturnType<typeof fakeFetch>) =>
  fetch.calls.filter(({ method, path }) => method === 'POST' && path === STOP);

const button = () => screen.findByRole('button', { name: 'Emergency stop' });

function offline(view: PrinterView): PrinterView {
  return { ...view, snapshot: { ...view.snapshot, connection: 'disconnected' } };
}

function klippy(state: PrinterView['snapshot']['klippy']): PrinterView {
  const view = printer();
  return { ...view, snapshot: { ...view.snapshot, klippy: state } };
}

describe('EmergencyStop', () => {
  it('is there during a print and takes two presses, the second naming the printer', async () => {
    const fetch = show(printing());
    const user = userEvent.setup();
    await user.click(await button());
    expect(stops(fetch)).toEqual([]);
    const dialog = await screen.findByRole('dialog', { name: 'Stop Mittens now?' });
    await user.click(within(dialog).getByRole('button', { name: 'Stop now' }));
    await waitFor(() => expect(stops(fetch)).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('Enter confirms, since the stop button holds the focus', async () => {
    const fetch = show(printing());
    const user = userEvent.setup();
    await user.click(await button());
    const dialog = await screen.findByRole('dialog');
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Stop now' })).toHaveFocus(),
    );
    await user.keyboard('{Enter}');
    await waitFor(() => expect(stops(fetch)).toHaveLength(1));
  });

  it('cancel sends nothing', async () => {
    const fetch = show(printing());
    const user = userEvent.setup();
    await user.click(await button());
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(stops(fetch)).toEqual([]);
  });

  it('tells the walk while the question is open', async () => {
    const onAsking = vi.fn();
    show(printing(), { status: 204 }, me(), onAsking);
    await userEvent.setup().click(await button());
    await waitFor(() => expect(onAsking).toHaveBeenLastCalledWith(true));
  });

  it('says to stop it at the machine when the printer did not take it', async () => {
    show(printing(), {
      status: 502,
      body: { code: 'emergency_stop_failed', error: 'The printer did not take it' },
    });
    const user = userEvent.setup();
    await user.click(await button());
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Stop now' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'The printer did not confirm the stop. It may still be running: switch it off at the machine.',
    );
  });

  it('closes quietly when the printer turned out to be shut down already', async () => {
    show(printing(), {
      status: 409,
      body: { code: 'already_shut_down', error: 'Refused' },
    });
    const user = userEvent.setup();
    await user.click(await button());
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Stop now' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it.each([
    ['offline', offline(printer())],
    ['shut down', klippy('shutdown')],
    ['in a Klipper error', klippy('error')],
  ])('is gone from a printer %s', async (_name, view) => {
    show(view);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole('button', { name: 'Emergency stop' })).not.toBeInTheDocument();
  });

  it('is gone for someone who may not operate printers', async () => {
    show(printing(), { status: 204 }, me({ roles: ['viewer'], permissions: ['printers.view'] }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole('button', { name: 'Emergency stop' })).not.toBeInTheDocument();
  });
});

describe('KlipperShutDown', () => {
  it('says how to bring a shut-down printer back', async () => {
    renderInApp(<KlipperShutDown printer={klippy('shutdown')} />, { clock });
    const notice = await screen.findByRole('alert');
    expect(notice).toHaveTextContent('Klipper is shut down');
    expect(notice).toHaveTextContent('restart its firmware');
  });

  it('stays away from a printer that runs', () => {
    renderInApp(<KlipperShutDown printer={printer()} />, { clock });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
