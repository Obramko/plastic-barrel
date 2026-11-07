import { FakeClock } from '@plastic-barrel/core';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { Me, PrinterView } from '../../app/api.ts';
import { fakeFetch, me, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { KlipperRestart } from './KlipperRestart.tsx';

const clock = new FakeClock(TEST_NOW);
const RESTART = `/api/printers/${printer().id}/restart`;

function klippy(state: PrinterView['snapshot']['klippy']): PrinterView {
  const view = printer();
  return { ...view, snapshot: { ...view.snapshot, klippy: state } };
}

function show(
  view: PrinterView,
  answer: { status: number; body?: unknown } = { status: 204 },
  user: Me = me(),
  onAsking?: (asking: boolean) => void,
) {
  const fetch = fakeFetch((method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (method === 'POST' && path === RESTART) return answer;
    return { status: 404 };
  });
  renderInApp(<KlipperRestart printer={view} onAsking={onAsking} />, { clock, fetch });
  return fetch;
}

const restarts = (fetch: ReturnType<typeof fakeFetch>) =>
  fetch.calls.filter(({ method, path }) => method === 'POST' && path === RESTART);

const firmware = () => screen.findByRole('button', { name: 'Restart firmware' });
const klipper = () => screen.findByRole('button', { name: 'Restart Klipper' });

describe('KlipperRestart', () => {
  it('offers only the firmware restart on a shutdown, which Klipper alone cannot leave', async () => {
    show(klippy('shutdown'));
    expect(await firmware()).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Restart Klipper' })).not.toBeInTheDocument();
    expect(screen.getByText(/only a firmware restart brings it back/)).toBeInTheDocument();
  });

  it('offers both restarts on an error', async () => {
    show(klippy('error'));
    expect(await firmware()).toBeInTheDocument();
    expect(await klipper()).toBeInTheDocument();
    expect(screen.getByText(/also resets the printer’s boards/)).toBeInTheDocument();
  });

  it('asks once, naming the printer, then sends the firmware restart', async () => {
    const fetch = show(klippy('shutdown'));
    const user = userEvent.setup();
    await user.click(await firmware());
    expect(restarts(fetch)).toEqual([]);
    const dialog = await screen.findByRole('dialog', { name: 'Restart firmware on Mittens?' });
    await user.click(within(dialog).getByRole('button', { name: 'Restart firmware' }));
    await waitFor(() => expect(restarts(fetch)).toHaveLength(1));
    expect(restarts(fetch)[0]?.body).toEqual({ kind: 'firmware' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('sends the Klipper restart as its own kind', async () => {
    const fetch = show(klippy('error'));
    const user = userEvent.setup();
    await user.click(await klipper());
    const dialog = await screen.findByRole('dialog', { name: 'Restart Klipper on Mittens?' });
    await user.click(within(dialog).getByRole('button', { name: 'Restart Klipper' }));
    await waitFor(() => expect(restarts(fetch)).toHaveLength(1));
    expect(restarts(fetch)[0]?.body).toEqual({ kind: 'klipper' });
  });

  it('says a restart does not mark the printer as checked', async () => {
    show(klippy('shutdown'));
    await userEvent.setup().click(await firmware());
    expect(await screen.findByRole('dialog')).toHaveTextContent(
      'This does not mark the printer as checked.',
    );
  });

  it('asks for the check only while the printer needs one', async () => {
    show({ ...klippy('shutdown'), needsCheck: { reason: 'emergency_stop' } });
    await firmware();
    expect(screen.getByRole('alert')).toHaveTextContent('mark it as checked');
    cleanup();
    show({ ...klippy('shutdown'), needsCheck: null });
    await firmware();
    expect(screen.getByRole('alert')).not.toHaveTextContent('mark it as checked');
  });

  it('cancel sends nothing', async () => {
    const fetch = show(klippy('shutdown'));
    const user = userEvent.setup();
    await user.click(await firmware());
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(restarts(fetch)).toEqual([]);
  });

  it('tells the walk while the question is open', async () => {
    const onAsking = vi.fn();
    show(klippy('shutdown'), { status: 204 }, me(), onAsking);
    await userEvent.setup().click(await firmware());
    await waitFor(() => expect(onAsking).toHaveBeenLastCalledWith(true));
  });

  it('keeps the dialog open with the reason when the printer did not take it', async () => {
    show(klippy('shutdown'), {
      status: 502,
      body: { code: 'restart_failed', error: 'The printer did not take it' },
    });
    const user = userEvent.setup();
    await user.click(await firmware());
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Restart firmware' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'The printer did not confirm the restart.',
    );
  });

  it('closes quietly when Klipper turned out to be running again', async () => {
    show(klippy('shutdown'), { status: 409, body: { code: 'not_shut_down', error: 'Refused' } });
    const user = userEvent.setup();
    await user.click(await firmware());
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Restart firmware' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('explains a shutdown and an error in their own words', async () => {
    show(klippy('shutdown'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Klipper is shut down');
  });

  it('names an error as one', async () => {
    show(klippy('error'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Klipper stopped with an error');
  });

  it.each(['ready', 'startup', 'disconnected'] as const)('stays away from Klipper %s', (state) => {
    renderInApp(<KlipperRestart printer={klippy(state)} />, { clock });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('someone who may not operate printers reads the notice without the buttons', async () => {
    show(
      klippy('shutdown'),
      { status: 204 },
      me({ roles: ['viewer'], permissions: ['printers.view'] }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('until someone restarts it');
    expect(screen.queryByRole('button', { name: 'Restart firmware' })).not.toBeInTheDocument();
  });
});
