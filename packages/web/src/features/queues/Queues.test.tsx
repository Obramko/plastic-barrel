import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Me } from '../../app/api.ts';
import { fakeFetch, me, place, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { AddPrinterDialog } from '../farm/AddPrinterDialog.tsx';
import { PrinterQueues } from './QueueServing.tsx';
import { QueuesView } from './QueuesView.tsx';

const clock = new FakeClock(TEST_NOW);

const MAIN = '00000000-0000-4000-8000-00000000d001';
const CAFE = '00000000-0000-4000-8000-00000000d002';
const SHOP = '00000000-0000-4000-8000-00000000c001';

const MITTENS = '00000000-0000-4000-8000-000000000001';
const WHISKERS = '00000000-0000-4000-8000-000000000002';
const LUNA = '00000000-0000-4000-8000-000000000003';
const SOCKS = '00000000-0000-4000-8000-000000000004';
const TIGER = '00000000-0000-4000-8000-000000000005';

const printers = [
  printer({ id: MITTENS, name: 'Mittens' }),
  printer({ id: WHISKERS, name: 'Whiskers' }),
  printer({ id: LUNA, name: 'Luna' }),
  printer({ id: SOCKS, name: 'Socks' }),
  printer({ id: TIGER, name: 'Tiger' }),
];

const main = {
  id: MAIN,
  name: 'Main',
  priority: 1,
  partsOrder: 'balanced_kits',
  customerId: null,
  printerIds: [MITTENS, WHISKERS, LUNA, SOCKS],
};
const cafe = {
  id: CAFE,
  name: 'Cat Café',
  priority: 2,
  partsOrder: 'part_by_part',
  customerId: SHOP,
  printerIds: [LUNA, SOCKS],
};

const customers = [{ id: SHOP, name: 'Cat Café', archived: false }];

const admin = me({
  username: 'tabby',
  roles: ['admin'],
  permissions: ['printers.view', 'printers.manage', 'queues.manage', 'orders.manage'],
});
const operator = me({ username: 'whiskers', permissions: ['printers.view'] });

function serve(
  extra: (method: string, path: string, body: unknown, query: URLSearchParams) => unknown = () =>
    null,
  user: Me = admin,
) {
  return fakeFetch((method, path, body, query) => {
    const answer = extra(method, path, body, query);
    if (answer !== null && answer !== undefined) {
      return answer as { status: number; body?: unknown };
    }
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/queues') return { status: 200, body: [main, cafe] };
    if (path === '/api/printers') return { status: 200, body: printers };
    if (path === '/api/customers') return { status: 200, body: customers };
    if (path === '/api/places') return { status: 200, body: [place()] };
    return { status: 404 };
  });
}

describe('the queues page', () => {
  it('lists the queues in priority order with their printers', async () => {
    renderInApp(<QueuesView />, { clock, fetch: serve() });
    const first = await screen.findByRole('listitem', { name: /Main/ });
    expect(first).toHaveTextContent('Balanced kits');
    // The printers are a separate answer; the list shows up before them.
    await waitFor(() => expect(first).toHaveTextContent('Mittens, Whiskers, Luna, Socks'));
    const second = screen.getByRole('listitem', { name: /Cat Café/ });
    expect(second).toHaveTextContent('Part by part · customer Cat Café');
    expect(second).toHaveTextContent('Luna, Socks');
    expect(await screen.findByText('2 queues, 5 printers')).toBeInTheDocument();
    expect(await screen.findByText(/Tiger serves no queue/)).toBeInTheDocument();
  });

  it('moving Cat Café up makes it first', async () => {
    const user = userEvent.setup();
    let order = [main, cafe];
    const fetch = serve((method, path, body) => {
      if (path === '/api/queues' && method === 'GET') return { status: 200, body: order };
      if (path === '/api/queues/order' && method === 'PUT') {
        const { ids } = body as { ids: string[] };
        order = ids.map((id) => [main, cafe].find((queue) => queue.id === id) ?? main);
        return { status: 200, body: order };
      }
      return null;
    });
    renderInApp(<QueuesView />, { clock, fetch });
    await screen.findByRole('listitem', { name: /Main/ });
    expect(screen.getByRole('button', { name: 'Move Main up' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Move Cat Café up' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/queues/order',
        body: { ids: [CAFE, MAIN] },
      }),
    );
    await waitFor(() =>
      expect(
        screen.getAllByRole('listitem').map((item) => item.getAttribute('aria-label')),
      ).toEqual(['Cat Café', 'Main']),
    );
    expect(screen.getByRole('button', { name: 'Move Cat Café down' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Move Cat Café up' })).toBeDisabled();
  });

  it('an operator sees the queues without edit buttons', async () => {
    renderInApp(<QueuesView />, { clock, fetch: serve(() => null, operator) });
    await screen.findByRole('listitem', { name: /Main/ });
    expect(screen.getByRole('listitem', { name: /Cat Café/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New queue' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Change/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Move/ })).toBeNull();
    expect(
      screen.getByText('Changing the queues needs the “Manage queues” permission.'),
    ).toBeInTheDocument();
  });

  it('deleting names the printers that stop serving the queue', async () => {
    const user = userEvent.setup();
    let deleted = false;
    const fetch = serve((method, path) => {
      if (method === 'DELETE' && path === `/api/queues/${CAFE}`) {
        deleted = true;
        return { status: 204 };
      }
      return null;
    });
    renderInApp(<QueuesView />, { clock, fetch });
    await screen.findByRole('listitem', { name: /Cat Café/ });
    await user.click(screen.getByRole('button', { name: 'Change Cat Café' }));
    const edit = await screen.findByRole('dialog', { name: 'Change Cat Café' });
    await user.click(within(edit).getByRole('button', { name: 'Delete queue' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete the queue Cat Café?' });
    expect(dialog).toHaveTextContent('Luna and Socks stop serving it.');
    await user.click(within(dialog).getByRole('button', { name: 'Delete queue' }));
    await waitFor(() => expect(deleted).toBe(true));
  });

  it('the last queue cannot be deleted, and the dialog says why', async () => {
    const user = userEvent.setup();
    const fetch = serve((method, path) =>
      method === 'GET' && path === '/api/queues' ? { status: 200, body: [main] } : null,
    );
    renderInApp(<QueuesView />, { clock, fetch });
    await user.click(await screen.findByRole('button', { name: 'Change Main' }));
    const edit = await screen.findByRole('dialog', { name: 'Change Main' });
    expect(within(edit).getByRole('button', { name: 'Delete queue' })).toBeDisabled();
    expect(edit).toHaveTextContent('The last queue cannot be deleted.');
  });

  it('a new queue saves its name, order, customer and printers', async () => {
    const user = userEvent.setup();
    const fetch = serve((method, path) => {
      if (method === 'POST' && path === '/api/queues') {
        return { status: 201, body: { ...cafe, id: '00000000-0000-4000-8000-00000000d003' } };
      }
      if (method === 'PUT' && path.endsWith('/printers')) return { status: 200, body: cafe };
      return null;
    });
    renderInApp(<QueuesView />, { clock, fetch });
    await user.click(await screen.findByRole('button', { name: 'New queue' }));
    const dialog = await screen.findByRole('dialog', { name: 'New queue' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Cat Café rush');
    await user.click(within(dialog).getByRole('radio', { name: /Part by part/ }));
    await user.click(within(dialog).getByRole('checkbox', { name: /Tiger/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Add queue' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/queues',
        body: { name: 'Cat Café rush', partsOrder: 'part_by_part', customerId: null },
      }),
    );
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/queues/00000000-0000-4000-8000-00000000d003/printers',
        body: { printerIds: [TIGER] },
      }),
    );
  });
});

describe('the add printer dialog', () => {
  it('the add dialog ticks the top queue', async () => {
    const user = userEvent.setup();
    const fetch = serve((method, path) =>
      method === 'POST' && path === '/api/printers'
        ? { status: 201, body: printer({ name: 'Tiger' }) }
        : null,
    );
    renderInApp(<AddPrinterDialog isOpen places={[place()]} printers={[]} onClose={() => {}} />, {
      clock,
      fetch,
    });
    const dialog = await screen.findByRole('dialog', { name: 'Add printer' });
    const top = await within(dialog).findByRole('checkbox', { name: /^1 · Main/ });
    expect(top).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: /^2 · Cat Café/ })).not.toBeChecked();
    await user.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Tiger');
    await user.type(
      within(dialog).getByRole('textbox', { name: 'Moonraker URL' }),
      'http://tiger.local:7125',
    );
    await user.click(within(dialog).getByRole('checkbox', { name: /^2 · Cat Café/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Add printer' }));
    await waitFor(() => {
      const post = fetch.calls.find((call) => call.method === 'POST');
      expect(post?.body).toMatchObject({ name: 'Tiger', queueIds: [MAIN, CAFE] });
    });
  });

  it('unticking every queue sends none', async () => {
    const user = userEvent.setup();
    const fetch = serve((method, path) =>
      method === 'POST' && path === '/api/printers'
        ? { status: 201, body: printer({ name: 'Tiger' }) }
        : null,
    );
    renderInApp(<AddPrinterDialog isOpen places={[place()]} printers={[]} onClose={() => {}} />, {
      clock,
      fetch,
    });
    const dialog = await screen.findByRole('dialog', { name: 'Add printer' });
    await user.click(await within(dialog).findByRole('checkbox', { name: /^1 · Main/ }));
    await user.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Tiger');
    await user.type(
      within(dialog).getByRole('textbox', { name: 'Moonraker URL' }),
      'http://tiger.local:7125',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Add printer' }));
    await waitFor(() => {
      const post = fetch.calls.find((call) => call.method === 'POST');
      expect(post?.body).toMatchObject({ queueIds: [] });
    });
  });
});

describe('the queues of a printer', () => {
  it('ticks the queues the printer serves and saves the choice', async () => {
    const user = userEvent.setup();
    const fetch = serve((method, path) =>
      method === 'PUT' && path === `/api/printers/${MITTENS}/queues`
        ? { status: 200, body: [main, cafe] }
        : null,
    );
    renderInApp(<PrinterQueues printerId={MITTENS} printerName="Mittens" />, { clock, fetch });
    const first = await screen.findByRole('checkbox', { name: /^1 · Main/ });
    expect(first).toBeChecked();
    const second = screen.getByRole('checkbox', { name: /^2 · Cat Café/ });
    expect(second).not.toBeChecked();
    expect(screen.getByRole('link', { name: /Order of the queues/ })).toBeInTheDocument();
    await user.click(second);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: `/api/printers/${MITTENS}/queues`,
        body: { queueIds: [MAIN, CAFE] },
      }),
    );
  });

  it('shows the choice but changes nothing without queues.manage', async () => {
    renderInApp(<PrinterQueues printerId={MITTENS} printerName="Mittens" />, {
      clock,
      fetch: serve(() => null, operator),
    });
    expect(await screen.findByRole('checkbox', { name: /^1 · Main/ })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(
      screen.getByText('Changing the queues needs the “Manage queues” permission.'),
    ).toBeInTheDocument();
  });
});
