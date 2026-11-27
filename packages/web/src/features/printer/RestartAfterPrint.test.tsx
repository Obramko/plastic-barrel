import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Me, PrinterView } from '../../app/api.ts';
import { fakeFetch, me, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { ArmedRestartNote, RestartMenu } from './RestartAfterPrint.tsx';

const clock = new FakeClock(TEST_NOW);
const ARM = `/api/printers/${printer().id}/restart-after-print`;

function job(state: string): PrinterView {
  const view = printer();
  return { ...view, snapshot: { ...view.snapshot, job: { ...view.snapshot.job, state } } };
}

function show(view: PrinterView, user: Me = me(), restarted = false) {
  const fetch = fakeFetch((method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (method === 'PUT' && path === ARM) return { status: 200, body: { restarted } };
    if (method === 'DELETE' && path === ARM) return { status: 204 };
    return { status: 404 };
  });
  renderInApp(
    <>
      <RestartMenu printer={view} size="icon" />
      <ArmedRestartNote printer={view} />
    </>,
    { clock, fetch },
  );
  return fetch;
}

const calls = (fetch: ReturnType<typeof fakeFetch>, method: string) =>
  fetch.calls.filter((call) => call.method === method && call.path === ARM);

describe('RestartMenu', () => {
  it('arms a firmware restart while a print runs, after asking', async () => {
    const fetch = show(job('printing'));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Restart' }));
    await user.click(
      await screen.findByRole('menuitem', { name: 'Restart firmware after the print…' }),
    );
    const dialog = await screen.findByRole('dialog', {
      name: 'Restart firmware on Mittens after the print?',
    });
    expect(dialog).toHaveTextContent('No new print starts until then.');
    expect(calls(fetch, 'PUT')).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Restart after the print' }));
    await waitFor(() => expect(calls(fetch, 'PUT')).toHaveLength(1));
    expect(calls(fetch, 'PUT')[0]?.body).toEqual({ kind: 'firmware' });
  });

  it('restarts Klipper on a free printer as the plain restart does', async () => {
    const fetch = show(job('standby'), me(), true);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Restart' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Restart Klipper…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Restart Klipper on Mittens?' });
    expect(dialog).toHaveTextContent('This does not mark the printer as checked.');
    await user.click(within(dialog).getByRole('button', { name: 'Restart Klipper' }));
    await waitFor(() => expect(calls(fetch, 'PUT')).toHaveLength(1));
    expect(calls(fetch, 'PUT')[0]?.body).toEqual({ kind: 'klipper' });
  });
});

describe('ArmedRestartNote', () => {
  const armed = (view: PrinterView): PrinterView => ({
    ...view,
    restartAfterPrint: { kind: 'firmware', name: 'whiskers', since: TEST_NOW.toISOString() },
  });

  it('says what waits and takes it back', async () => {
    const fetch = show(armed(job('printing')));
    expect(await screen.findByText(/The firmware restarts once the print ends/)).toHaveTextContent(
      'as whiskers asked',
    );
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Do not restart' }));
    await waitFor(() => expect(calls(fetch, 'DELETE')).toHaveLength(1));
  });

  it('shows no button to a person who may not restart printers', async () => {
    show(armed(job('printing')), me({ permissions: ['printers.view'] }));
    expect(await screen.findByText(/The firmware restarts once the print ends/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Do not restart' })).not.toBeInTheDocument();
  });
});
